// Канбан РОПа — общие помощники расчётов «Висяков» (контроль циклов, engine/control.ts). Только SELECT.
// НАГРУЗКА (инцидент 01.12: после выкатки у приложения кончился пул соединений): весь расчёт — на ОДНОМ соединении,
// запросы строго последовательно, READ ONLY + statement_timeout 20 с (withStaleDb); расчёты сериализованы (serial).
// ЛАГ: звонки доезжают из Roan с задержкой (p90 ~11 мин) → считаем на evalAt = min(сейчас, фронтир va.calls − 15 мин).
import type { PoolClient } from 'pg';
import { analyticsDb } from '@/lib/db/clients';
import { getAllRopAndDirectorIds } from '@/lib/org/callControlScope';
import { CEMETERY_DAYS, STALE_ALL_STAGES } from './staleRules';

export const CALLS_MARGIN_MS = 15 * 60_000;
export const CALLS_STALE_MS = 60 * 60_000;

export interface OrgRow {
  id: string; name: string | null; active: boolean; rop_id: string | null; rop_name: string | null;
  team_id: string | null; team_name: string | null; branch: string | null;
}

export type Q = Pick<PoolClient, 'query'>;
const STATEMENT_TIMEOUT = '20s';

/** Весь расчёт на одном соединении пула: READ ONLY, statement_timeout, запросы — последовательно. */
export async function withStaleDb<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  const client = await analyticsDb().connect();
  try {
    await client.query('BEGIN READ ONLY');
    await client.query(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'`);
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => null);
    throw e;
  } finally {
    client.release();
  }
}

/** Расчёты по очереди: экран, бот и «прислать мне» не держат по соединению каждый одновременно. */
let chain: Promise<unknown> = Promise.resolve();
export function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => null);
  return run;
}

export async function callsFrontier(q: Q = analyticsDb()): Promise<number | null> {
  const r = await q.query<{ last: string | null }>(
    `SELECT max(called_at) AS last FROM va.calls WHERE failed_at_stage IS NULL AND called_at > now() - interval '3 days'`,
  );
  return r.rows[0]?.last ? new Date(r.rows[0].last).getTime() : null;
}

/** Оргструктура: все строки (и неактивные — сделки висят и на уволенных), активная строка приоритетнее. */
export async function loadOrg(q: Q): Promise<Map<string, OrgRow>> {
  const r = await q.query<OrgRow>(
    `SELECT DISTINCT ON (manager_bitrix_user_id::text) manager_bitrix_user_id::text AS id, manager_name AS name,
            coalesce(is_active, false) AS active, rop_bitrix_user_id::text AS rop_id, rop_name,
            department_id::text AS team_id, department_name AS team_name, branch
       FROM sa.org_resolved_hierarchy
      WHERE manager_bitrix_user_id IS NOT NULL
      ORDER BY manager_bitrix_user_id::text, is_active DESC NULLS LAST`,
  );
  return new Map(r.rows.map(x => [x.id, x]));
}

/** Кладбище: сколько сделок в колонках (плюс «Срочно обработать») стоит дольше 30 дн. — по РОПам. */
export async function loadCemetery(): Promise<Map<string, { name: string; count: number }>> {
  const leaders = await getAllRopAndDirectorIds();
  const [org, r] = await serial(() => withStaleDb(async q => [await loadOrg(q), await q.query<{ manager_id: string | null; cnt: number }>(
      `WITH d AS (SELECT deal_id, stage_id, current_manager_id, created_at FROM sa.deals WHERE stage_id = ANY($1::text[])),
            ev AS (SELECT e.deal_id, e.stage_id, max(e.event_at) AS at FROM sa.deal_events e
                     JOIN d ON d.deal_id = e.deal_id AND d.stage_id = e.stage_id
                    WHERE e.stage_id = ANY($1::text[]) GROUP BY 1, 2)
       SELECT d.current_manager_id::text AS manager_id, count(*)::int AS cnt
         FROM d LEFT JOIN ev ON ev.deal_id = d.deal_id AND ev.stage_id = d.stage_id
        WHERE coalesce(ev.at, d.created_at) < now() - make_interval(days => $2)
        GROUP BY 1`,
      [[...STALE_ALL_STAGES], CEMETERY_DAYS],
  )] as const));
  const out = new Map<string, { name: string; count: number }>();
  for (const x of r.rows) {
    const { ropId, ropName } = ropOf(x.manager_id ?? '', org, leaders.ropIds);
    const e = out.get(ropId) ?? { name: ropName, count: 0 };
    e.count += x.cnt; out.set(ropId, e);
  }
  return out;
}

export function ropOf(mid: string, org: Map<string, OrgRow>, ropIds: Set<string>): { ropId: string; ropName: string } {
  const row = org.get(mid);
  // Сделка на самом РОПе — его же блок (он и должен раскидать).
  if (ropIds.has(mid)) return { ropId: mid, ropName: row?.name ?? `#${mid}` };
  if (row?.rop_id) return { ropId: row.rop_id, ropName: row.rop_name ?? org.get(row.rop_id)?.name ?? `#${row.rop_id}` };
  return { ropId: '', ropName: 'Без РОПа в оргструктуре' };
}

/**
 * «Сегодня ни одного действия»: нет звонка (исх./принятый), события сделки, новой сделки, поставленной/закрытой задачи.
 * Те же источники, что у сторожа МОПов, но одним запросом на соединении расчёта (без Монолитики/канбана повторки —
 * они в другой БД; менеджер, работавший только в Монолитике, редкость).
 */
export const ACTIVE_TODAY_SQL = `SELECT DISTINCT mid FROM (
    SELECT c.manager_id::text AS mid FROM va.calls c
     WHERE c.manager_id = ANY($1::bigint[]) AND c.called_at >= $2::timestamptz AND c.called_at < $3::timestamptz
       AND c.failed_at_stage IS NULL AND (c.direction::text = 'outbound' OR coalesce(c.result::text, '') <> 'missed')
    UNION ALL
    SELECT e.manager_id::text FROM sa.deal_events e
     WHERE e.manager_id = ANY($1::int[]) AND e.event_at >= $2::timestamptz AND e.event_at < $3::timestamptz
    UNION ALL
    SELECT d.current_manager_id::text FROM sa.deals d
     WHERE d.current_manager_id = ANY($1::int[]) AND d.created_at >= $2::timestamptz AND d.created_at < $3::timestamptz
    UNION ALL
    SELECT t.created_by::text FROM sa.bitrix_task_current t
     WHERE t.created_at >= $2::timestamptz AND t.created_at < $3::timestamptz AND t.created_by::text = ANY($1::text[])
    UNION ALL
    SELECT t.closed_by::text FROM sa.bitrix_task_current t
     WHERE t.closed_at >= $2::timestamptz AND t.closed_at < $3::timestamptz AND t.closed_by::text = ANY($1::text[])
  ) x`;


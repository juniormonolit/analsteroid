// Свой досинк открытых дел сделок (решение владельца 03.12: «Свой досинк дел»).
//
// Проблема: sa.deals.activities (снимок от n8n) обновляется только при изменении самой сделки, поэтому
// закрытое/перенесённое/удалённое дело висит со старой датой → ложные просрочки в «Делах и задачах»
// и в колонке «Дело на». Пишем свой снимок в public.deal_open_activities (миграция 311); читатели берут
// его с фолбэком на sa.deals.activities (lib/reports/dealActivitiesSource.ts). n8n не трогаем и с ним
// не боремся: он пишет свою колонку, мы — свою таблицу.
//
// Тик раз в 10 минут, три работы по очереди:
//   1) изменённые дела: crm.activity.list `>LAST_UPDATED` с прошлого тика (с запасом 10 мин) → их сделки
//      → все открытые дела этих сделок пачками по 50 → снимок;
//   2) перепроверка «ставших просроченными»: удалённое дело в `>LAST_UPDATED` не видно, а вредит оно,
//      только когда его срок прошёл (ложная просрочка). Поэтому сделки, у которых в НАШЕМ снимке срок
//      дела истёк с прошлой перепроверки, спрашиваем у Битрикса заново — удалённое исчезает за ≤10 мин;
//   3) полная сверка всех открытых сделок (~7 тыс., ~140 batch-запросов): раз в сутки ночью
//      (20:00–07:00 МСК, правило вежливости владельца) или сразу, если сверки ещё не было (первый
//      запуск) — тогда днём, с паузами 2 с. Ловит удалённые дела с будущим сроком и всё, что пропустили.
//
// Пул БД общий (инциденты с исчерпанием): один коннект за раз, только последовательные запросы,
// SET LOCAL statement_timeout, тик не стартует, пока идёт предыдущий. Лог — одна строка [activities-sync].

import type { PoolClient } from 'pg';
import { analyticsDb, systemDb } from '@/lib/db/clients';
import { isPoliteHours } from '@/lib/bitrix/dealAddress';
import { fetchOpenActivities, listChangedActivityDeals, mskIso, type SnapshotItem } from '@/lib/bitrix/dealActivities';

const OVERLAP_MS = 10 * 60_000;
/** После рестарта не догоняем дольше этого — остальное подберёт ночная сверка. */
const MAX_CATCHUP_MS = 6 * 3600_000;
const SWEEP_EVERY_MS = 20 * 3600_000;
/** Строки, которые давно не трогали (сделка закрыта и выпала из сверки), — чистим. */
const PRUNE_AFTER = `interval '7 days'`;
const STATEMENT_TIMEOUT = `'20s'`;

type Via = 'tick' | 'overdue' | 'sweep';

let running = false;
let lastTickStart: number | null = null;
let lastOverdueCheck: number | null = null;
let lastSweepAt: number | null | undefined;   // undefined — ещё не читали из БД

async function inTx<T>(fn: (c: PoolClient) => Promise<T>, pool = systemDb()): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT}`);
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** Пишет снимки пачки сделок; возвращает, у скольких снимок реально изменился. */
async function writeSnapshots(rows: Map<number, SnapshotItem[]>, via: Via): Promise<number> {
  if (rows.size === 0) return 0;
  const payload = JSON.stringify([...rows].map(([deal_id, activities]) => ({ deal_id, activities })));
  return inTx(async c => {
    const r = await c.query<{ changed: string }>(
      `WITH src AS (
         SELECT (e->>'deal_id')::bigint AS deal_id, e->'activities' AS activities
           FROM jsonb_array_elements($1::jsonb) e
       ),
       prev AS (
         SELECT t.deal_id, t.activities FROM public.deal_open_activities t JOIN src USING (deal_id)
       ),
       up AS (
         INSERT INTO public.deal_open_activities (deal_id, activities, synced_at, via)
         SELECT deal_id, activities, now(), $2 FROM src
         ON CONFLICT (deal_id) DO UPDATE
           SET activities = EXCLUDED.activities, synced_at = EXCLUDED.synced_at, via = EXCLUDED.via
         RETURNING deal_id
       )
       SELECT count(*) FILTER (WHERE p.activities IS DISTINCT FROM s.activities) AS changed
         FROM src s LEFT JOIN prev p USING (deal_id)
        WHERE EXISTS (SELECT 1 FROM up WHERE up.deal_id = s.deal_id)`,
      [payload, via],
    );
    return Number(r.rows[0]?.changed ?? 0);
  });
}

async function loadState(): Promise<void> {
  const r = await inTx(c => c.query<{ last_any: Date | null; last_sweep: Date | null }>(
    `SELECT max(synced_at) AS last_any, max(synced_at) FILTER (WHERE via = 'sweep') AS last_sweep
       FROM public.deal_open_activities`));
  const row = r.rows[0];
  const now = Date.now();
  const lastAny = row?.last_any ? new Date(row.last_any).getTime() : null;
  lastTickStart = lastAny ? Math.max(lastAny, now - MAX_CATCHUP_MS) : now - 2 * 3600_000;
  lastOverdueCheck = lastTickStart;
  lastSweepAt = row?.last_sweep ? new Date(row.last_sweep).getTime() : null;
}

/** Сделки, у которых в нашем снимке срок дела (не задачи) истёк в окне (from, now]. */
async function newlyOverdueDeals(fromMs: number): Promise<number[]> {
  const r = await inTx(c => c.query<{ deal_id: string }>(
    `SELECT DISTINCT o.deal_id
       FROM public.deal_open_activities o, jsonb_array_elements(o.activities) x
      WHERE COALESCE(x->>'type', '') <> 'CRM_TASKS_TASK'
        AND x->>'date_end' IS NOT NULL AND x->>'date_end' NOT LIKE '9999-12-31%'
        AND (x->>'date_end')::timestamptz >  $1::timestamptz
        AND (x->>'date_end')::timestamptz <= now()`,
    [new Date(fromMs).toISOString()]));
  return r.rows.map(x => Number(x.deal_id));
}

/** Все открытые сделки — из sa.deals (тот же критерий «активной», что у отчётов). */
async function openDealIds(): Promise<number[]> {
  const r = await inTx(c => c.query<{ deal_id: string }>(
    `SELECT d.deal_id FROM deals d JOIN stages s ON s.id = d.stage_id
      WHERE s.stage_type NOT IN ('WON', 'LOSS') ORDER BY d.deal_id`), analyticsDb());
  return r.rows.map(x => Number(x.deal_id));
}

export interface TickStats {
  changedActivities: number; touchedDeals: number; overdueDeals: number; written: number; changed: number;
  failed: number; requests: number; sweep: null | { deals: number; written: number; changed: number; requests: number; failed: number };
  ms: number;
}

export async function activitiesSyncTick(): Promise<TickStats | null> {
  if (running) return null;
  running = true;
  const t0 = Date.now();
  try {
    const webhook = process.env.BITRIX_WEBHOOK_URL || '';
    if (!webhook) return null;
    if (lastTickStart === null || lastSweepAt === undefined) await loadState();
    const polite = isPoliteHours();
    const pauseMs = polite ? 1500 : 300;

    // 1) изменённые дела
    const since = (lastTickStart ?? t0) - OVERLAP_MS;
    const changed = await listChangedActivityDeals(webhook, mskIso(since));
    // 2) ставшие просроченными по нашему снимку
    const overdueFrom = (lastOverdueCheck ?? t0) - OVERLAP_MS;
    const overdue = (await newlyOverdueDeals(overdueFrom)).filter(id => !changed.dealIds.includes(id));

    const stats: TickStats = {
      changedActivities: changed.activities, touchedDeals: changed.dealIds.length, overdueDeals: overdue.length,
      written: 0, changed: 0, failed: 0, requests: changed.requests, sweep: null, ms: 0,
    };
    for (const [ids, via] of [[changed.dealIds, 'tick'], [overdue, 'overdue']] as const) {
      if (ids.length === 0) continue;
      const res = await fetchOpenActivities(webhook, ids, pauseMs, async chunk => {
        stats.written += chunk.size;
        stats.changed += await writeSnapshots(chunk, via);
      });
      stats.requests += res.requests;
      stats.failed += res.failed.length;
    }
    lastTickStart = t0;
    lastOverdueCheck = t0;

    // 3) полная сверка
    const sweepDue = lastSweepAt === null || (!polite && t0 - (lastSweepAt ?? 0) > SWEEP_EVERY_MS);
    if (sweepDue) {
      const ids = await openDealIds();
      const sw = { deals: ids.length, written: 0, changed: 0, requests: 0, failed: 0 };
      const res = await fetchOpenActivities(webhook, ids, polite ? 2000 : 300, async chunk => {
        sw.written += chunk.size;
        sw.changed += await writeSnapshots(chunk, 'sweep');
      });
      sw.requests = res.requests;
      sw.failed = res.failed.length;
      await inTx(c => c.query(`DELETE FROM public.deal_open_activities WHERE synced_at < now() - ${PRUNE_AFTER}`));
      lastSweepAt = Date.now();
      stats.sweep = sw;
    }

    stats.ms = Date.now() - t0;
    const sweepPart = stats.sweep
      ? `; сверка: ${stats.sweep.deals} открытых сделок, записано ${stats.sweep.written}, изменилось ${stats.sweep.changed}, ошибок ${stats.sweep.failed}, запросов ${stats.sweep.requests}`
      : '';
    console.log(`[activities-sync] изменённых дел ${stats.changedActivities} по ${stats.touchedDeals} сделкам, `
      + `ставших просроченными ${stats.overdueDeals}; записано ${stats.written}, изменилось ${stats.changed}, `
      + `ошибок ${stats.failed}, запросов к Битриксу ${stats.requests}${sweepPart}; ${stats.ms} мс${polite ? ' (вежливый режим)' : ''}`);
    return stats;
  } catch (err) {
    const code = (err as { code?: string })?.code;
    // 42P01 — миграция 311 ещё не накачена: молчим, следующий тик попробует снова.
    if (code !== '42P01') console.error(`[activities-sync] тик упал за ${Date.now() - t0} мс:`, err instanceof Error ? err.message : err);
    return null;
  } finally {
    running = false;
  }
}

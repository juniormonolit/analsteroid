// «Висяки» канбана РОПа — контроль циклов (ТЗ tz/2026-12-01_rop-cycles-control.md). Только SELECT.
// Висяк = сделка в колонке цикла (окно свежести), висит > часа рабочего времени, звонка после базы нет
// (правила — staleRules.ts). Звонок — va.calls (failed_at_stage IS NULL; исходящий любой или принятый входящий),
// по самой сделке ИЛИ по любой сделке того же контакта (Р4).
// Отчёт строится по РОПам всей компании (решение владельца: «для директора отчёт по РОПам»).
// ЛАГ: звонки доезжают из Roan с задержкой (p90 ~11 мин) → считаем на evalAt = min(сейчас, фронтир va.calls − 15 мин),
// как сторож МОПов (lib/bots/idleWatch.ts).
// НАГРУЗКА (инцидент 01.12: после выкатки у приложения кончился пул соединений): весь расчёт — на ОДНОМ соединении,
// запросы строго последовательно, READ ONLY + statement_timeout 20 с; расчёты сериализованы (не больше одного
// одновременно на процесс), результат для экрана — общий кэш на 3 мин (getStaleReportCached), после ошибки — пауза.
import type { PoolClient } from 'pg';
import { analyticsDb } from '@/lib/db/clients';
import { getAllRopAndDirectorIds } from '@/lib/org/callControlScope';
import { dealUrl } from './config';
import {
  CEMETERY_DAYS, STALE_ALL_STAGES, STALE_GROUPS, isUnprocessedOverdue, STALE_GROUP_KEYS, groupOfStage, isStale, callBaseMs, workingMinutes,
  mskAtMinutes, mskDateOf, type StaleGroup,
} from './staleRules';

const CALLS_MARGIN_MS = 15 * 60_000;
const UNPROCESSED_STAGE_IDS = STALE_GROUPS.find(g => g.key === 'unprocessed')!.stages;
const CALLS_STALE_MS = 60 * 60_000;

export type Holder = 'manager' | 'leader' | 'inactive';
export type GroupCounts = Record<StaleGroup, number>;
const zero = (): GroupCounts => ({ unprocessed: 0, priced: 0, repeatNew: 0, sold: 0 });

export interface StaleDeal {
  id: number;
  title: string;
  amount: number;
  stageName: string;
  group: StaleGroup;
  /** Попала в текущую стадию (ISO). */
  since: string;
  /** Рабочих минут без звонка от базы. */
  waitMin: number;
  lastCall: string | null;
  url: string;
}

export interface StaleManager {
  id: string;
  name: string;
  holder: Holder;
  /** Сегодня ни одного действия (звонок, сделка, задача, Монолитика) — только для holder='manager'. */
  idleToday: boolean;
  counts: GroupCounts;
  total: number;
  /** Все «Срочно обработать» > 1 рабочего часа без звонка, без окна давности (главная цифра). */
  unprocessedAll: number;
  deals: StaleDeal[];
}

export interface StaleRop {
  /** bitrix id РОПа; '' — сделки на аккаунтах без РОПа в оргструктуре. */
  id: string;
  name: string;
  counts: GroupCounts;
  total: number;
  /** Главная цифра: все «Срочно обработать» > 1 рабочего часа без звонка (свежие — counts.unprocessed). */
  unprocessedAll: number;
  /** «Не раскидано» (Р13): необработанные на РОПе/руководителе, на неактивных аккаунтах, на менеджерах без действий сегодня. */
  notDistributed: { onLeader: number; onInactive: number; onIdle: number; deals: StaleDeal[]; idleNames: string[] };
  managers: StaleManager[];
}

export interface StaleReport {
  generatedAt: string;
  /** Момент, на который посчитано (с учётом лага звонков). */
  evalAt: string;
  callsFrontier: string | null;
  /** Звонки стоят > 1 ч — отчёт неполный (ложные «нет звонка»). */
  callsStale: boolean;
  totals: GroupCounts & { all: number; unprocessedAll: number };
  rops: StaleRop[];
}

interface DealRow {
  deal_id: number; deal_name: string | null; amount: string | null; stage_id: string; stage_name: string | null;
  manager_id: string | null; since: string; last_call: string | null;
}
interface OrgRow { id: string; name: string | null; active: boolean; rop_id: string | null; rop_name: string | null }

type Q = Pick<PoolClient, 'query'>;
const STATEMENT_TIMEOUT = '20s';

/** Весь расчёт на одном соединении пула: READ ONLY, statement_timeout, запросы — последовательно. */
async function withStaleDb<T>(fn: (q: Q) => Promise<T>): Promise<T> {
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
function serial<T>(fn: () => Promise<T>): Promise<T> {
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
async function loadOrg(q: Q): Promise<Map<string, OrgRow>> {
  const r = await q.query<OrgRow>(
    `SELECT DISTINCT ON (manager_bitrix_user_id::text) manager_bitrix_user_id::text AS id, manager_name AS name,
            coalesce(is_active, false) AS active, rop_bitrix_user_id::text AS rop_id, rop_name
       FROM sa.org_resolved_hierarchy
      WHERE manager_bitrix_user_id IS NOT NULL
      ORDER BY manager_bitrix_user_id::text, is_active DESC NULLS LAST`,
  );
  return new Map(r.rows.map(x => [x.id, x]));
}

/**
 * Сделки колонок + момент попадания в текущую стадию — ОДНИМ проходом по sa.deal_events (без коррелированного
 * подзапроса на каждую сделку). Экспортирован SQL — для EXPLAIN на проде (scripts/explain-rop-stale.sql).
 */
export const DEALS_SQL = `WITH d AS (
       SELECT d.deal_id, d.deal_name, d.amount, d.stage_id, d.contact_id, d.current_manager_id, d.created_at
         FROM sa.deals d
        WHERE d.stage_id = ANY($1::text[])
     ), ev AS (
       SELECT e.deal_id, e.stage_id, max(e.event_at) AS at
         FROM sa.deal_events e
         JOIN d ON d.deal_id = e.deal_id AND d.stage_id = e.stage_id
        WHERE e.stage_id = ANY($1::text[])
        GROUP BY 1, 2
     ), x AS (
       SELECT d.*, greatest(d.created_at, coalesce(ev.at, d.created_at)) AS since
         FROM d LEFT JOIN ev ON ev.deal_id = d.deal_id AND ev.stage_id = d.stage_id
     )
     SELECT x.deal_id, x.deal_name, x.amount::text AS amount, x.stage_id, s.name AS stage_name,
            x.current_manager_id::text AS manager_id, x.contact_id, x.since
       FROM x LEFT JOIN sa.stages s ON s.id = x.stage_id
      -- окна групп — в JS; «Срочно обработать» берём целиком (главная цифра — без окна давности)
      WHERE x.since >= now() - interval '15 days' OR x.stage_id = ANY($2::text[])`;

/** Звонок, который засчитывается: не служебная строка n8n; исходящий (любой исход) или принятый входящий. */
const CALL_OK = `c.failed_at_stage IS NULL AND (c.direction::text = 'outbound' OR coalesce(c.result::text, '') <> 'missed')`;
/** Последний звонок по сделке — по списку id (индекс по deal_id), без OR с контактом. */
export const CALLS_BY_DEAL_SQL = `SELECT c.deal_id::text AS k, max(c.called_at) AS last
       FROM va.calls c
      WHERE c.deal_id = ANY($1::bigint[]) AND c.called_at <= $2::timestamptz AND ${CALL_OK}
      GROUP BY 1`;
/**
 * Последний звонок по контакту за CONTACT_CALLS_DAYS (звонок, привязанный n8n к соседней сделке клиента).
 * Индекса по va.calls(contact_id) нет; `contact_id = ANY(массив ~3 тыс.)` перебирал массив на каждой из ~220 тыс.
 * строк окна (EXPLAIN прода 01.12: 4,5–13 с). Join с unnest — хэш-соединение, массив проверяется за O(1).
 */
export const CALLS_BY_CONTACT_SQL = `SELECT c.contact_id::text AS k, max(c.called_at) AS last
       FROM va.calls c
       JOIN (SELECT DISTINCT unnest($1::int[]) AS cid) k ON k.cid = c.contact_id
      WHERE c.called_at >= now() - make_interval(days => $3)
        AND c.called_at <= $2::timestamptz AND ${CALL_OK}
      GROUP BY 1`;
const CONTACT_CALLS_DAYS = 120;

/**
 * Сделки колонок контроля с моментом попадания и последним звонком (по сделке — за всё время, по контакту — за 120 дн.).
 * Три множественных запроса вместо подзапроса на сделку: прежний OR (deal_id | contact_id) не шёл по индексу и
 * сканировал va.calls на каждую из ~3 тыс. сделок (на проде > 90 с). Окна и «висит» — в JS (staleRules).
 */
async function loadDeals(db: Q, evalMs: number): Promise<DealRow[]> {
  const evalIso = new Date(evalMs).toISOString();
  const deals = await db.query<Omit<DealRow, 'last_call'> & { contact_id: number | null }>(
    DEALS_SQL, [[...STALE_ALL_STAGES], [...UNPROCESSED_STAGE_IDS]],
  );
  const dealIds = deals.rows.map(r => r.deal_id);
  const byDeal = dealIds.length ? await db.query<{ k: string; last: string }>(CALLS_BY_DEAL_SQL, [dealIds, evalIso]) : { rows: [] };
  const dealLast = new Map(byDeal.rows.map(r => [r.k, new Date(r.last).getTime()]));
  // Контакт нужен только сделкам, где звонка по самой сделке после базы звонка нет (база ≥ попадания в стадию).
  const contactIds = [...new Set(deals.rows
    .filter(r => {
      const g = groupOfStage(r.stage_id);
      const base = g ? callBaseMs(g, new Date(r.since).getTime(), evalMs) : new Date(r.since).getTime();
      return !((dealLast.get(String(r.deal_id)) ?? -Infinity) >= base);
    })
    .map(r => r.contact_id).filter((c): c is number => !!c))];
  const byContact = contactIds.length
    ? await db.query<{ k: string; last: string }>(CALLS_BY_CONTACT_SQL, [contactIds, evalIso, CONTACT_CALLS_DAYS]) : { rows: [] };
  const contactLast = new Map(byContact.rows.map(r => [r.k, new Date(r.last).getTime()]));
  return deals.rows.map(r => {
    const a = dealLast.get(String(r.deal_id));
    const b = r.contact_id ? contactLast.get(String(r.contact_id)) : undefined;
    const last = Math.max(a ?? -Infinity, b ?? -Infinity);
    return { ...r, last_call: Number.isFinite(last) ? new Date(last).toISOString() : null };
  });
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

function ropOf(mid: string, org: Map<string, OrgRow>, ropIds: Set<string>): { ropId: string; ropName: string } {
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
const ACTIVE_TODAY_SQL = `SELECT DISTINCT mid FROM (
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

export function buildStaleReport(now = Date.now()): Promise<StaleReport> {
  return serial(() => buildStaleReportNow(now));
}

/** Экран и «прислать мне»: один расчёт на всех раз в 3 мин; идущий расчёт не дублируется; после ошибки — 2 мин паузы. */
const CACHE_MS = 3 * 60_000;
const ERROR_PAUSE_MS = 2 * 60_000;
let memo: { at: number; report: StaleReport } | null = null;
let inflight: Promise<StaleReport> | null = null;
let lastError: { at: number; message: string } | null = null;

export function getStaleReportCached(): Promise<StaleReport> {
  const t = Date.now();
  if (memo && t - memo.at < CACHE_MS) return Promise.resolve(memo.report);
  if (inflight) return inflight;
  if (lastError && t - lastError.at < ERROR_PAUSE_MS) {
    // Не долбим БД повторами: отдаём прошлый результат, если есть, иначе ту же ошибку.
    return memo ? Promise.resolve(memo.report) : Promise.reject(new Error(lastError.message));
  }
  inflight = buildStaleReport()
    .then(r => { memo = { at: Date.now(), report: r }; lastError = null; return r; })
    .catch(e => { lastError = { at: Date.now(), message: e instanceof Error ? e.message : String(e) }; throw e; })
    .finally(() => { inflight = null; });
  return inflight;
}

async function buildStaleReportNow(now: number): Promise<StaleReport> {
  // Оргроли (analytics + system) — до захвата соединения расчёта: одновременно не больше двух соединений.
  const leaders = await getAllRopAndDirectorIds();
  const t0 = Date.now();
  const r = await withStaleDb(async q => {
    const frontier = await callsFrontier(q);
    const evalMs = frontier == null ? now : Math.min(now, frontier - CALLS_MARGIN_MS);
    const rows = await loadDeals(q, evalMs);
    const org = await loadOrg(q);
    return { frontier, evalMs, rows, org };
  });
  return assemble(now, r.frontier, r.evalMs, r.rows, r.org, leaders, t0);
}

async function assemble(
  now: number, frontier: number | null, evalMs: number, rows: DealRow[], org: Map<string, OrgRow>,
  leaders: Awaited<ReturnType<typeof getAllRopAndDirectorIds>>, t0: number,
): Promise<StaleReport> {
  const callsStale = frontier == null || now - frontier > CALLS_STALE_MS;
  const leaderIds = new Set([...leaders.ropIds, ...leaders.directorIds]);

  // Висяки
  type Hit = StaleDeal & { managerId: string };
  const hits: Hit[] = [];
  // Главная цифра: все «Срочно обработать» > 1 рабочего часа без звонка (менеджер → штук), без окна давности.
  const overdueAll = new Map<string, number>();
  for (const r of rows) {
    const group = groupOfStage(r.stage_id);
    if (!group) continue;
    const sinceMs = new Date(r.since).getTime();
    const callMs = r.last_call ? new Date(r.last_call).getTime() : null;
    if (group === 'unprocessed' && isUnprocessedOverdue(sinceMs, callMs, evalMs)) {
      const mid = r.manager_id ?? '';
      overdueAll.set(mid, (overdueAll.get(mid) ?? 0) + 1);
    }
    if (!isStale(group, sinceMs, callMs, evalMs)) continue;
    const amount = Number(r.amount);
    hits.push({
      id: r.deal_id, title: r.deal_name?.trim() || `Сделка ${r.deal_id}`,
      amount: Number.isFinite(amount) && amount > 0 && amount < 1e9 ? amount : 0,
      stageName: r.stage_name ?? r.stage_id, group, since: new Date(sinceMs).toISOString(),
      waitMin: workingMinutes(callBaseMs(group, sinceMs, evalMs), evalMs),
      lastCall: callMs != null ? new Date(callMs).toISOString() : null, url: dealUrl(r.deal_id),
      managerId: r.manager_id ?? '',
    });
  }

  const holderOf = (mid: string): Holder => {
    if (leaderIds.has(mid)) return 'leader';
    return org.get(mid)?.active ? 'manager' : 'inactive';
  };

  // «Сегодня ни одного действия» — только у активных менеджеров с висяками (сигналы сторожа МОПов, без слабого task_touch).
  const managerIds = [...new Set(hits.map(h => h.managerId).filter(m => m && holderOf(m) === 'manager'))];
  const idle = new Set<string>();
  if (managerIds.length) {
    const dayStart = new Date(mskAtMinutes(mskDateOf(evalMs), 0)).toISOString();
    const nums = managerIds.filter(m => /^\d{1,10}$/.test(m));
    const active = await withStaleDb(q => q.query<{ mid: string }>(ACTIVE_TODAY_SQL, [nums, dayStart, new Date(now).toISOString()]));
    const was = new Set(active.rows.map(x => x.mid));
    for (const m of managerIds) if (!was.has(m)) idle.add(m);
  }
  console.log(`[rop-stale] расчёт ${Date.now() - t0} мс: сделок ${rows.length}, висяков ${hits.length}`);

  const rops = new Map<string, StaleRop>();
  const mgrs = new Map<string, StaleManager>();
  const getRop = (managerId: string): StaleRop => {
    const { ropId, ropName } = ropOf(managerId, org, leaders.ropIds);
    let rop = rops.get(ropId);
    if (!rop) {
      rop = { id: ropId, name: ropName, counts: zero(), total: 0, unprocessedAll: 0, notDistributed: { onLeader: 0, onInactive: 0, onIdle: 0, deals: [], idleNames: [] }, managers: [] };
      rops.set(ropId, rop);
    }
    return rop;
  };
  const getMgr = (managerId: string): StaleManager => {
    const rop = getRop(managerId);
    const key = `${rop.id}|${managerId}`;
    let m = mgrs.get(key);
    if (!m) {
      const holder = holderOf(managerId);
      m = {
        id: managerId, name: org.get(managerId)?.name ?? (managerId ? `#${managerId}` : 'без ответственного'),
        holder, idleToday: holder === 'manager' && idle.has(managerId), counts: zero(), total: 0, unprocessedAll: 0, deals: [],
      };
      mgrs.set(key, m);
      rop.managers.push(m);
    }
    return m;
  };

  for (const h of hits) {
    const rop = getRop(h.managerId);
    const m = getMgr(h.managerId);
    const { managerId: _mid, ...deal } = h;
    void _mid;
    m.counts[h.group]++; m.total++; m.deals.push(deal);
    rop.counts[h.group]++; rop.total++;
    if (h.group === 'unprocessed') {
      const nd = rop.notDistributed;
      if (m.holder === 'leader') { nd.onLeader++; nd.deals.push(deal); }
      else if (m.holder === 'inactive') { nd.onInactive++; nd.deals.push(deal); }
      else if (m.idleToday) { nd.onIdle++; nd.deals.push(deal); if (!nd.idleNames.includes(m.name)) nd.idleNames.push(m.name); }
    }
  }
  let unprocessedAll = 0;
  for (const [mid, n] of overdueAll) {
    getMgr(mid).unprocessedAll += n;
    getRop(mid).unprocessedAll += n;
    unprocessedAll += n;
  }
  for (const rop of rops.values()) {
    rop.managers.sort((a, b) => b.unprocessedAll - a.unprocessedAll || b.counts.unprocessed - a.counts.unprocessed || b.total - a.total || a.name.localeCompare(b.name, 'ru'));
    for (const m of rop.managers) m.deals.sort((a, b) => STALE_GROUP_KEYS.indexOf(a.group) - STALE_GROUP_KEYS.indexOf(b.group) || b.waitMin - a.waitMin);
  }
  const totals = { ...zero(), all: hits.length, unprocessedAll };
  for (const h of hits) totals[h.group]++;

  return {
    generatedAt: new Date(now).toISOString(), evalAt: new Date(evalMs).toISOString(),
    callsFrontier: frontier != null ? new Date(frontier).toISOString() : null, callsStale, totals,
    // Худшие сверху: главная цифра — необработанные > 1 ч, затем остальные висяки и «не раскидано».
    rops: [...rops.values()].sort((a, b) =>
      b.unprocessedAll - a.unprocessedAll || b.total - a.total || b.notDistributed.deals.length - a.notDistributed.deals.length || a.name.localeCompare(b.name, 'ru')),
  };
}

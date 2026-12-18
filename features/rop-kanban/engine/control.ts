// «Висяки по РОПам», итерация 2 (требования владельца 01.12): контроль циклов одним расчётом на всю компанию.
//  1) Необработанные (NEW, C1:NEW) — все текущие; > 1 рабочего часа — «не трогали» (ни одного исходящего с попадания
//     в стадию) / «недозвон» (исходящие были, разговора > 20 с нет) / «разговор был, стадию не сменили».
//  2) Брони — все текущие (бронь + подтверждённая), был ли звонок сегодня, «на сегодня» (дело на сегодня/просрочено);
//     доля прозвона: переведённые в бронь в прошлый рабочий день (без проданных после перевода) → прозвонены ли сегодня.
//  3) Плитки за сегодня по менеджерам (клиент суммирует по выбранной структуре): необработанные, цена дешевле, запрос
//     логисту, звонки (все/исх./время), продажи и брони (шт., сумма — как у ТВ: sold_at / reserved_at сегодня).
//  4) «Созвонился и озвучил» / «Отправил КП и позвонил» — все зависшие, дни в стадии.
//  5) Необработанные повторные (C2:NEW, C3:NEW) — как п.1.
// Звонок — va.calls (failed_at_stage IS NULL) по сделке ИЛИ по контакту (контакт — за 120 дн.); «разговор» — длительность
// > 20 с и не пропущенный (то же правило «дозвона», что в Большом брате и канбане повторки).
// Нагрузка: всё на ОДНОМ соединении последовательно (withStaleDb: READ ONLY, statement_timeout 20 с), расчёты
// сериализованы (serial), экран берёт общий кэш на 3 мин (getControlCached). Только SELECT.
import { getAllRopAndDirectorIds } from '@/lib/org/callControlScope';
import { salesManagerIds } from '@/lib/org/salesOrgTree';
import {
  CLIENT_FUNNELS, TALK_SEC, bucketOf, type CCall, type ClientKind, type CDeal, type ControlReport, type CPerson, type CUnprocDeal,
} from './controlShared';

export * from './controlShared';
import { BETTER_PRICE_STAGES, LOGIST_REQUEST_STAGES, RESERVED_STAGES, dealUrl } from './config';
import {
  CALLS_MARGIN_MS, CALLS_STALE_MS, callsFrontier, loadOrg, ropOf, serial, withStaleDb, type OrgRow, type Q,
} from './stale';
import { mskAtMinutes, mskDateOf, prevWorkingDate, workingMinutes } from './staleRules';
import { nextActivityAtSql } from '@/lib/reports/nextActivity';

export const UNPROCESSED = ['NEW', 'C1:NEW'] as const;
export const REPEAT_NEW = ['C2:NEW', 'C3:NEW'] as const;
/** Подтверждённые брони (ЧЛ, B2C, ЮЛ «ждём оплату», B2B «ждём оплату») — «все брони» вместе с RESERVED_STAGES. */
export const CONFIRMED_RESERVE = ['1', 'C2:5', 'C1:2', 'C3:FINAL_INVOICE'] as const;
export const PRICED = ['FINAL_INVOICE', 'C1:FINAL_INVOICE', 'C3:PREPAYMENT_INVOICE'] as const;
const CONTACT_CALLS_DAYS = 120;
/** Все стадии броней: обычная + подтверждённая. */
const ALL_RESERVE: string[] = [...RESERVED_STAGES, ...CONFIRMED_RESERVE];
const DAY_MS = 86_400_000;

// ── SQL ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Сделки контролируемых стадий + момент попадания в стадию (один проход по deal_events). */
export const C_DEALS_SQL = `WITH d AS (
       SELECT d.deal_id, d.deal_name, d.amount, d.stage_id, d.contact_id, d.current_manager_id, d.created_at, d.funnel_id
         FROM sa.deals d WHERE d.stage_id = ANY($1::text[])
     ), ev AS (
       SELECT e.deal_id, e.stage_id, max(e.event_at) AS at
         FROM sa.deal_events e JOIN d ON d.deal_id = e.deal_id AND d.stage_id = e.stage_id
        WHERE e.stage_id = ANY($1::text[]) GROUP BY 1, 2
     )
     SELECT d.deal_id, d.deal_name, d.amount::text AS amount, d.stage_id, s.name AS stage_name, d.contact_id,
            d.current_manager_id::text AS manager_id, greatest(d.created_at, coalesce(ev.at, d.created_at)) AS since, d.funnel_id
       FROM d LEFT JOIN ev ON ev.deal_id = d.deal_id AND ev.stage_id = d.stage_id
       LEFT JOIN sa.stages s ON s.id = d.stage_id`;

/** Правка 08.12 (Осипов: «сделай, чтоб только бронь попадала, подтверждёнка не нужна»): база — только перевод в ОБЫЧНУЮ
 *  бронь ($4); переход «бронь → подтверждённая» в базу больше не попадает ($1 оставлен в запросе формально — тип параметра).
 *  Было: переведены в бронь или подтверждённую бронь ($1 — все стадии броней) в прошлый рабочий день [$2, $3) — сделки в
 *  любой текущей стадии; kr / kc — в какие из них заходила ($4 — стадии обычной брони). ТЗ 03.12 п.3: проданные после
 *  перевода (sold_at ≥ момента перевода) не считаются — прозванивать нечего (пример Осипова: «в больших уже продажа»). */
export const C_RESERVE_DAY_SQL = `SELECT d.deal_id, d.deal_name, d.amount::text AS amount, d.stage_id, s.name AS stage_name, d.contact_id,
            d.current_manager_id::text AS manager_id, x.at AS since, x.kr, x.kc, d.funnel_id
       FROM (SELECT e.deal_id, min(e.event_at) AS at,
                    bool_or(e.stage_id = ANY($4::text[])) AS kr, bool_or(NOT (e.stage_id = ANY($4::text[]))) AS kc
               FROM sa.deal_events e
              WHERE e.stage_id = ANY($4::text[]) AND $1::text[] IS NOT NULL AND e.event_at >= $2::timestamptz AND e.event_at < $3::timestamptz
              GROUP BY 1) x
       JOIN sa.deals d ON d.deal_id = x.deal_id
       LEFT JOIN sa.stages s ON s.id = d.stage_id
      WHERE NOT coalesce(d.sold_at >= x.at, false)`;

/** «Дело на» текущих броней — то же определение, что колонка отчётов (lib/reports/nextActivity.ts). */
export const C_RESERVE_NEXT_SQL = `SELECT d.deal_id::text AS k, ${nextActivityAtSql('d', 's')} AS next_at
       FROM sa.deals d LEFT JOIN sa.stages s ON s.id = d.stage_id
      WHERE d.deal_id = ANY($1::bigint[])`;

/** Продажи и брони сегодня — как у ТВ (features/tv/engine/feed.ts): sold_at / reserved_at с полуночи МСК. */
export const C_TODAY_DEALS_SQL = `SELECT d.deal_id, d.deal_name, d.amount::text AS amount, d.stage_id, s.name AS stage_name, d.contact_id,
            d.current_manager_id::text AS manager_id, coalesce(d.sold_at, d.reserved_at) AS since,
            (d.sold_at >= $1::timestamptz) AS sold, d.funnel_id
       FROM sa.deals d LEFT JOIN sa.stages s ON s.id = d.stage_id
      WHERE d.sold_at >= $1::timestamptz
         -- бронь сегодня, кроме проданных сегодня же (как у ТВ: такие считаются продажей)
         OR (d.reserved_at >= $1::timestamptz AND NOT coalesce(d.sold_at >= $1::timestamptz, false))`;

const OK = `(c.direction::text = 'outbound' OR coalesce(c.result::text, '') <> 'missed')`;
const TALK = `(coalesce(c.duration_seconds, 0) > ${TALK_SEC} AND coalesce(c.result::text, '') <> 'missed')`;

/** Звонки по сделке с её «since»: последний, были ли исходящие/разговор после since, был ли звонок сегодня. */
export const C_CALLS_DEAL_SQL = `SELECT k.id::text AS k,
            max(c.called_at) FILTER (WHERE ${OK}) AS last_call,
            bool_or(c.direction::text = 'outbound' AND c.called_at >= k.since) AS out_since,
            bool_or(${TALK} AND c.called_at >= k.since) AS talk_since,
            bool_or(${OK} AND c.called_at >= k.since) AS ok_since,
            bool_or(${OK} AND c.called_at >= $3::timestamptz) AS today
       FROM unnest($1::bigint[], $2::timestamptz[]) AS k(id, since)
       JOIN va.calls c ON c.deal_id = k.id
      WHERE c.failed_at_stage IS NULL AND c.called_at <= $4::timestamptz
      GROUP BY 1`;

/** То же по контакту (звонок, привязанный n8n к соседней сделке клиента), окно 120 дн. Хэш-соединение по unnest. */
export const C_CALLS_CONTACT_SQL = `SELECT k.id::text AS k,
            max(c.called_at) FILTER (WHERE ${OK}) AS last_call,
            bool_or(c.direction::text = 'outbound' AND c.called_at >= k.since) AS out_since,
            bool_or(${TALK} AND c.called_at >= k.since) AS talk_since,
            bool_or(${OK} AND c.called_at >= k.since) AS ok_since,
            bool_or(${OK} AND c.called_at >= $4::timestamptz) AS today
       FROM unnest($1::bigint[], $2::int[], $3::timestamptz[]) AS k(id, cid, since)
       JOIN va.calls c ON c.contact_id = k.cid
      WHERE c.failed_at_stage IS NULL AND c.called_at >= now() - make_interval(days => ${CONTACT_CALLS_DAYS})
        AND c.called_at <= $5::timestamptz
      GROUP BY 1`;

/** Звонки сегодня по менеджерам (как calls_count_all / calls_outgoing_count_all: только привязанные к сделке). */
// Фильтр ЧЛ/ЮЛ (владелец 17.12): плюс разрез по воронке сделки звонка — cl 'chl' (воронки 0, 2) / 'ul' (1, 3) / ''
// (звонок без сделки или сделка другой воронки — только в «Все»).
export const C_CALLS_TODAY_SQL = `SELECT c.manager_id::text AS mid,
            CASE WHEN d.funnel_id IN (0, 2) THEN 'chl' WHEN d.funnel_id IN (1, 3) THEN 'ul' ELSE '' END AS cl,
            count(*)::int AS n_all,
            count(*) FILTER (WHERE c.direction::text = 'outbound')::int AS n_out,
            coalesce(sum(c.duration_seconds) FILTER (WHERE coalesce(c.result::text, '') <> 'missed'), 0)::int AS sec
       FROM va.calls c LEFT JOIN sa.deals d ON d.deal_id = c.deal_id
      WHERE c.failed_at_stage IS NULL AND c.called_at >= $1::timestamptz AND c.called_at <= $2::timestamptz
      GROUP BY 1, 2`;

// ── расчёт ───────────────────────────────────────────────────────────────────────────────────────────────────────

interface Row {
  deal_id: number; deal_name: string | null; amount: string | null; stage_id: string; stage_name: string | null;
  contact_id: number | null; manager_id: string | null; since: string; sold?: boolean; kr?: boolean; kc?: boolean;
  funnel_id?: number | string | null;
}
interface CallAgg { last: number | null; outSince: boolean; talkSince: boolean; okSince: boolean; today: boolean }

const money = (v: string | null) => { const n = Number(v); return Number.isFinite(n) && n > 0 && n < 1e9 ? n : 0; };

async function callAggs(q: Q, rows: Row[], dayStartIso: string, evalIso: string, mark: (n: string) => void = () => {}): Promise<Map<number, CallAgg>> {
  // Дубли по сделке схлопываются в ПОСЛЕДНЮЮ строку: resDay идёт в needCalls последним, поэтому «since» брони,
  // переведённой вчера, — момент перевода (на нём держится calledSince).
  const uniq = [...new Map(rows.map(r => [r.deal_id, r])).values()];
  const out = new Map<number, CallAgg>();
  if (!uniq.length) return out;
  const merge = (r: { k: string; last_call: string | null; out_since: boolean; talk_since: boolean; ok_since: boolean; today: boolean }) => {
    const id = Number(r.k);
    const cur = out.get(id) ?? { last: null, outSince: false, talkSince: false, okSince: false, today: false };
    const last = r.last_call ? new Date(r.last_call).getTime() : null;
    out.set(id, {
      last: last != null && (cur.last == null || last > cur.last) ? last : cur.last,
      outSince: cur.outSince || !!r.out_since, talkSince: cur.talkSince || !!r.talk_since, okSince: cur.okSince || !!r.ok_since,
      today: cur.today || !!r.today,
    });
  };
  type R = { k: string; last_call: string | null; out_since: boolean; talk_since: boolean; ok_since: boolean; today: boolean };
  const byDeal = await q.query<R>(C_CALLS_DEAL_SQL, [uniq.map(r => r.deal_id), uniq.map(r => r.since), dayStartIso, evalIso]);
  byDeal.rows.forEach(merge);
  mark('V4 звонки по сделке');
  const withContact = uniq.filter(r => r.contact_id);
  if (withContact.length) {
    const byContact = await q.query<R>(C_CALLS_CONTACT_SQL,
      [withContact.map(r => r.deal_id), withContact.map(r => r.contact_id), withContact.map(r => r.since), dayStartIso, evalIso]);
    byContact.rows.forEach(merge);
  }
  mark('V5 звонки по контакту');
  return out;
}

function toDeal(r: Row, agg: CallAgg | undefined, evalMs: number): CDeal {
  const sinceMs = new Date(r.since).getTime();
  return {
    id: r.deal_id, title: r.deal_name?.trim() || `Сделка ${r.deal_id}`, amount: money(r.amount),
    stageId: r.stage_id, stageName: r.stage_name ?? r.stage_id, managerId: r.manager_id ?? '',
    since: new Date(sinceMs).toISOString(),
    workMin: evalMs - sinceMs > 14 * DAY_MS ? 14 * 9 * 60 : workingMinutes(sinceMs, evalMs),
    days: Math.max(0, Math.floor((evalMs - sinceMs) / DAY_MS)),
    lastCall: agg?.last != null ? new Date(agg.last).toISOString() : null, calledToday: !!agg?.today, url: dealUrl(r.deal_id),
    funnel: r.funnel_id == null ? null : Number(r.funnel_id),
  };
}

/** Звонки по менеджерам [все, исх., секунд] — строки запроса разрезаны по воронке, здесь складываются. */
function sumCalls(rows: { mid: string; n_all: number; n_out: number; sec: number }[]): Record<string, [number, number, number]> {
  const out: Record<string, [number, number, number]> = {};
  for (const c of rows) {
    const t = out[c.mid] ?? [0, 0, 0];
    out[c.mid] = [t[0] + c.n_all, t[1] + c.n_out, t[2] + c.sec];
  }
  return out;
}

export function buildControlReport(now = Date.now()): Promise<ControlReport> {
  return serial(() => buildNow(now));
}

async function buildNow(now: number): Promise<ControlReport> {
  const t0 = Date.now();
  const st: string[] = [];
  let lap = t0;
  const mark = (name: string) => { const t = Date.now(); st.push(`${name} ${t - lap}`); lap = t; };
  const leaders = await getAllRopAndDirectorIds();
  mark('оргроли');
  // Итерация 3 (владелец): только сделки и звонки менеджеров «Отдела продаж» — РОПы, руководители, неактивные и
  // служебные аккаунты, люди вне отделов продаж не считаются вовсе.
  const sales = await salesManagerIds();
  mark('отдел продаж');
  const allStages = [...UNPROCESSED, ...REPEAT_NEW, ...RESERVED_STAGES, ...CONFIRMED_RESERVE, ...PRICED, ...BETTER_PRICE_STAGES, ...LOGIST_REQUEST_STAGES];
  const res = await withStaleDb(async q => {
    mark('соединение');
    const frontier = await callsFrontier(q);
    mark('фронтир');
    const evalMs = frontier == null ? now : Math.min(now, frontier - CALLS_MARGIN_MS);
    const today = mskDateOf(evalMs);
    const dayStart = new Date(mskAtMinutes(today, 0)).toISOString();
    const evalIso = new Date(evalMs).toISOString();
    const reserveDay = prevWorkingDate(today);
    const deals = (await q.query<Row>(C_DEALS_SQL, [allStages])).rows;
    mark('V1 сделки');
    const resDay = (await q.query<Row>(C_RESERVE_DAY_SQL, [ALL_RESERVE,
      new Date(mskAtMinutes(reserveDay, 0)).toISOString(), new Date(mskAtMinutes(reserveDay, 24 * 60)).toISOString(), [...RESERVED_STAGES]])).rows;
    mark('V2 брони вчера');
    const resIds = deals.filter(r => ALL_RESERVE.includes(r.stage_id) && sales.has(r.manager_id ?? '')).map(r => r.deal_id);
    const nextAt = new Map<number, number>();
    if (resIds.length) {
      for (const r of (await q.query<{ k: string; next_at: string | null }>(C_RESERVE_NEXT_SQL, [resIds])).rows) {
        if (r.next_at) nextAt.set(Number(r.k), new Date(r.next_at).getTime());
      }
    }
    mark('V2b дела броней');
    const todayDeals = (await q.query<Row>(C_TODAY_DEALS_SQL, [dayStart])).rows;
    mark('V3 сегодня');
    // Звонки нужны необработанным, повторным, броням, доле прозвона и «Озвучил»; плиточным спискам — нет.
    const needCalls = [...deals.filter(r => !(BETTER_PRICE_STAGES as readonly string[]).includes(r.stage_id)
      && !(LOGIST_REQUEST_STAGES as readonly string[]).includes(r.stage_id)), ...resDay];
    const aggs = await callAggs(q, needCalls, dayStart, evalIso, mark);
    const calls = (await q.query<{ mid: string; cl: '' | ClientKind; n_all: number; n_out: number; sec: number }>(C_CALLS_TODAY_SQL, [dayStart, evalIso])).rows;
    mark('V6 звонки сегодня');
    const org = await loadOrg(q);
    mark('оргструктура');
    const dayEnd = mskAtMinutes(today, 24 * 60);
    return { frontier, evalMs, dayStart, dayEnd, reserveDay, deals, resDay, nextAt, todayDeals, aggs, calls, org, needCallsCount: needCalls.length };
  });
  const { frontier, evalMs, dayEnd, reserveDay, deals, resDay, nextAt, todayDeals, aggs, calls, org, needCallsCount } = res;

  const inSet = (set: readonly string[]) => (r: Row) => set.includes(r.stage_id) && sales.has(r.manager_id ?? '');
  const unproc = (set: readonly string[]): CUnprocDeal[] => deals.filter(inSet(set)).map(r => {
    const d = toDeal(r, aggs.get(r.deal_id), evalMs);
    return { ...d, bucket: bucketOf(d.workMin, aggs.get(r.deal_id)) };
  }).sort((a, b) => b.workMin - a.workMin);
  const plain = (rows: Row[]) => rows.filter(r => sales.has(r.manager_id ?? '')).map(r => toDeal(r, aggs.get(r.deal_id), evalMs));

  const report: ControlReport = {
    generatedAt: new Date(now).toISOString(), evalAt: new Date(evalMs).toISOString(),
    callsFrontier: frontier != null ? new Date(frontier).toISOString() : null,
    callsStale: frontier == null || now - frontier > CALLS_STALE_MS,
    reserveDay,
    people: {},
    unprocessed: unproc(UNPROCESSED),
    repeatNew: unproc(REPEAT_NEW),
    reservations: plain(deals.filter(inSet(ALL_RESERVE))).map(d => {
      const na = nextAt.get(d.id);
      // «Бронь на сегодня» — ближайшее открытое дело на сегодня или уже просрочено (до конца дня МСК).
      return { ...d, resKind: (RESERVED_STAGES as readonly string[]).includes(d.stageId) ? 'r' as const : 'c' as const,
        nextAt: na != null ? new Date(na).toISOString() : null, dueToday: na != null && na < dayEnd };
    }).sort((a, b) => Number(a.calledToday) - Number(b.calledToday) || b.days - a.days),
    reserveShare: resDay.filter(r => sales.has(r.manager_id ?? '')).map(r => ({
      ...toDeal(r, aggs.get(r.deal_id), evalMs), resKind: r.kr && r.kc ? 'rc' as const : r.kc ? 'c' as const : 'r' as const,
      // Правка Осипова 04.12: «прозвоненные со вчера» — любой звонок с момента перевода в бронь (вчерашний вечер тоже).
      calledSince: !!aggs.get(r.deal_id)?.okSince,
    })).sort((a, b) => Number(a.calledSince) - Number(b.calledSince)),
    priced: plain(deals.filter(inSet(PRICED))).sort((a, b) => b.days - a.days),
    betterPrice: plain(deals.filter(inSet(BETTER_PRICE_STAGES))),
    logistRequest: plain(deals.filter(inSet(LOGIST_REQUEST_STAGES))),
    salesToday: plain(todayDeals.filter(r => r.sold)),
    resToday: plain(todayDeals.filter(r => !r.sold)),
    callsByManager: sumCalls(calls.filter(c => sales.has(c.mid))),
    callsByManagerClient: {
      chl: sumCalls(calls.filter(c => sales.has(c.mid) && c.cl === 'chl')),
      ul: sumCalls(calls.filter(c => sales.has(c.mid) && c.cl === 'ul')),
    },
  };

  // Люди — менеджеры отдела продаж из отчёта: филиал, отдел (= отдел РОПа в оргструктуре), РОП.
  const ids = new Set<string>([
    ...[report.unprocessed, report.repeatNew, report.reservations, report.reserveShare, report.priced, report.betterPrice,
      report.logistRequest, report.salesToday, report.resToday].flatMap(l => l.map(d => d.managerId)),
    ...Object.keys(report.callsByManager),
  ]);
  for (const id of ids) report.people[id] = personOf(id, org, leaders.ropIds);
  console.log(`[rop-control] расчёт ${Date.now() - t0} мс: сделок ${deals.length + resDay.length + todayDeals.length}, звонков-сделок ${needCallsCount}; этапы: ${st.join(', ')} мс`);
  return report;
}

// ── общий кэш для экрана и «прислать мне» ─────────────────────────────────────────────────────────────────────

const CACHE_MS = 3 * 60_000;
const ERROR_PAUSE_MS = 2 * 60_000;
let memo: { at: number; report: ControlReport } | null = null;
let inflight: Promise<ControlReport> | null = null;
let lastError: { at: number; message: string } | null = null;

export function getControlCached(): Promise<ControlReport> {
  const t = Date.now();
  if (memo && t - memo.at < CACHE_MS) return Promise.resolve(memo.report);
  if (inflight) return inflight;
  if (lastError && t - lastError.at < ERROR_PAUSE_MS) {
    return memo ? Promise.resolve(memo.report) : Promise.reject(new Error(lastError.message));
  }
  inflight = buildControlReport()
    .then(r => { memo = { at: Date.now(), report: r }; lastError = null; return r; })
    .catch(e => { lastError = { at: Date.now(), message: e instanceof Error ? e.message : String(e) }; throw e; })
    .finally(() => { inflight = null; });
  return inflight;
}

// ── дрилл-даун звонков (плитки «Кол-во звонков» / «Звонки, время») ─────────────────────────────────────────────

const CALLS_LIST_LIMIT = 2000;
const callsMemo = new Map<string, { at: number; list: CCall[] }>();

/** Звонки сегодня по менеджерам (пусто — вся компания), до 2000 последних; client — только по сделкам ЧЛ / ЮЛ.
 *  Кэш 2 мин на набор менеджеров. */
export async function callsToday(managerIds: string[], outOnly: boolean, client: ClientKind | null = null): Promise<CCall[]> {
  const ids = [...new Set(managerIds.filter(m => /^\d{1,10}$/.test(m)))].sort();
  const key = `${outOnly ? 'o' : 'a'}:${client ?? ''}:${ids.join(',')}`;
  const hit = callsMemo.get(key);
  if (hit && Date.now() - hit.at < 2 * 60_000) return hit.list;
  const dayStart = new Date(mskAtMinutes(mskDateOf(Date.now()), 0)).toISOString();
  const rows = await serial(() => withStaleDb(q => q.query<{
    at: string; mid: string; dir: string; res: string | null; sec: number | null; deal_id: string | null; deal_name: string | null;
  }>(
    `SELECT c.called_at AS at, c.manager_id::text AS mid, c.direction::text AS dir, c.result::text AS res,
            c.duration_seconds AS sec, c.deal_id::text AS deal_id, d.deal_name
       FROM va.calls c LEFT JOIN sa.deals d ON d.deal_id = c.deal_id
      WHERE c.failed_at_stage IS NULL AND c.called_at >= $1::timestamptz
        ${ids.length ? 'AND c.manager_id = ANY($2::bigint[])' : 'AND $2::bigint[] IS NOT NULL'}
        ${outOnly ? "AND c.direction::text = 'outbound'" : ''}
        ${client ? `AND d.funnel_id IN (${CLIENT_FUNNELS[client].join(', ')})` : ''}
      ORDER BY c.called_at DESC LIMIT ${CALLS_LIST_LIMIT}`,
    [dayStart, ids],
  )));
  const list: CCall[] = rows.rows.map(r => ({
    at: new Date(r.at).toISOString(), managerId: r.mid, dir: r.dir === 'outbound' ? 'outbound' : 'inbound', missed: r.res === 'missed',
    sec: r.sec ?? 0, dealId: r.deal_id ? Number(r.deal_id) : null, dealTitle: r.deal_name, url: r.deal_id ? dealUrl(Number(r.deal_id)) : null,
  }));
  if (callsMemo.size > 50) callsMemo.clear();
  callsMemo.set(key, { at: Date.now(), list });
  return list;
}

export function personOf(id: string, org: Map<string, OrgRow>, ropIds: Set<string>): CPerson {
  const o = org.get(id);
  const { ropId, ropName } = ropOf(id, org, ropIds);
  return {
    name: o?.name ?? `#${id}`, ropId, ropName,
    teamId: o?.team_id ?? 'none', teamName: o?.team_name ?? 'Без отдела', branch: o?.branch ?? 'СПб',
  };
}

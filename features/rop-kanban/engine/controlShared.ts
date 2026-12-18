// «Висяки по РОПам» v2 — типы и чистые функции (без БД): общие для движка (control.ts), экрана и бота.
import { STALE_AFTER_WORK_MIN } from './staleRules';

/** «Разговор» — длительность больше стольких секунд и не пропущенный (правило «дозвона» Большого брата/повторки). */
export const TALK_SEC = 20;

export type Bucket = 'fresh' | 'untouched' | 'noAnswer' | 'talked';

export interface CDeal {
  id: number;
  title: string;
  amount: number;
  stageId: string;
  stageName: string;
  managerId: string;
  /** Попала в текущую стадию (ISO). */
  since: string;
  /** Рабочих минут в стадии (до 14 дн. считается точно, дальше — «много»). */
  workMin: number;
  days: number;
  lastCall: string | null;
  calledToday: boolean;
  url: string;
  /** Только брони (reservations / reserveShare): вид брони — 'r' обычная, 'c' подтверждённая, 'rc' — вчера прошла
   *  обе (фильтр «Бронь / Подтверждённая» на экране, ТЗ 03.12). Для текущих броней — по стадии сейчас. */
  resKind?: ResKind;
  /** Только текущие брони: ближайшее открытое дело (ISO) — «Дело на», как в отчётах (lib/reports/nextActivity). */
  nextAt?: string | null;
  /** Только текущие брони: «бронь на сегодня» — ближайшее дело на сегодня или просрочено (ТЗ 03.12). */
  dueToday?: boolean;
  /** Только reserveShare: был звонок (исх. или принятый вх.) с момента перевода в бронь — «прозвонена со вчера». */
  calledSince?: boolean;
  /** Воронка сделки (sa.deals.funnel_id) — для фильтра ЧЛ/ЮЛ. */
  funnel?: number | null;
}
export type ResKind = 'r' | 'c' | 'rc';
export type ResFilter = 'all' | 'r' | 'c';
/** Фильтр «Все / Бронь / Подтверждённая» (общий для экрана и, при надобности, бота). */
export const resKindMatch = (f: ResFilter, k: ResKind | undefined) => f === 'all' || !k || k.includes(f);
export interface CUnprocDeal extends CDeal { bucket: Bucket }

/** Менеджер отдела продаж (итерация 3: только они) — иерархия как в отчёте «По менеджерам»: филиал → отдел (РОП). */
export interface CPerson { name: string; ropId: string; ropName: string; teamId: string; teamName: string; branch: string }

export interface CTiles {
  unprocessed: number; betterPrice: number; logistRequest: number;
  callsAll: number; callsOut: number; callsSec: number;
  salesN: number; salesSum: number; resN: number; resSum: number;
}
export const TILE_ZERO: CTiles = { unprocessed: 0, betterPrice: 0, logistRequest: 0, callsAll: 0, callsOut: 0, callsSec: 0, salesN: 0, salesSum: 0, resN: 0, resSum: 0 };

export interface ControlReport {
  generatedAt: string;
  evalAt: string;
  callsFrontier: string | null;
  callsStale: boolean;
  /** Прошлый рабочий день — база доли прозвона броней. */
  reserveDay: string;
  people: Record<string, CPerson>;
  unprocessed: CUnprocDeal[];
  repeatNew: CUnprocDeal[];
  reservations: CDeal[];
  /** Переведены в бронь или подтверждённую бронь в прошлый рабочий день (стадия сейчас — любая, кроме проданных
   *  после перевода: прозванивать нечего — ТЗ 03.12 п.3). */
  reserveShare: CDeal[];
  priced: CDeal[];
  betterPrice: CDeal[];
  logistRequest: CDeal[];
  salesToday: CDeal[];
  resToday: CDeal[];
  /** Звонки сегодня по менеджерам: [все, исх., секунд разговора]. */
  callsByManager: Record<string, [number, number, number]>;
  /** То же по воронке сделки звонка — для фильтра ЧЛ/ЮЛ (звонки без сделки — только в callsByManager). */
  callsByManagerClient?: Record<ClientKind, Record<string, [number, number, number]>>;
  /** Применённый фильтр ЧЛ/ЮЛ (filterControlReport); нет — вся компания. */
  client?: ClientKind | null;
}

// ── Фильтр ЧЛ / ЮЛ (владелец 17.12: «в висяк мониторе нужен фильтр юрики/физики») ────────────────────────────────
// Признак — воронка сделки, как кнопки ЧЛ/ЮЛ доски больших чеков (features/big-deals-kanban/engine/filters.ts
// clientFunnels): ЧЛ — воронки 0 и 2 (частные, повторные частные), ЮЛ — 1 и 3 (юрлица, повторные юрлица).
export type ClientKind = 'chl' | 'ul';
export const CLIENT_FUNNELS: Record<ClientKind, readonly number[]> = { chl: [0, 2], ul: [1, 3] };
export const CLIENT_LABEL: Record<ClientKind, string> = { chl: 'ЧЛ', ul: 'ЮЛ' };
export const parseClient = (v: string | null | undefined): ClientKind | null => (v === 'chl' || v === 'ul' ? v : null);
export const funnelIs = (client: ClientKind, funnel: number | null | undefined) => funnel != null && CLIENT_FUNNELS[client].includes(funnel);

/** Отчёт только по сделкам ЧЛ или ЮЛ — считается на сервере (маршрут /api/rop-kanban/control?client=), все списки и
 *  звонки; null — без изменений. */
export function filterControlReport(r: ControlReport, client: ClientKind | null): ControlReport {
  if (!client) return { ...r, client: null };
  const keep = <T extends CDeal>(l: T[]) => l.filter(d => funnelIs(client, d.funnel));
  return {
    ...r, client,
    unprocessed: keep(r.unprocessed), repeatNew: keep(r.repeatNew), reservations: keep(r.reservations),
    reserveShare: keep(r.reserveShare), priced: keep(r.priced), betterPrice: keep(r.betterPrice),
    logistRequest: keep(r.logistRequest), salesToday: keep(r.salesToday), resToday: keep(r.resToday),
    callsByManager: r.callsByManagerClient?.[client] ?? {},
  };
}


export interface CCall { at: string; managerId: string; dir: 'inbound' | 'outbound'; missed: boolean; sec: number; dealId: number | null; dealTitle: string | null; url: string | null }


/** Корзина необработанной: свежая (≤ 1 рабочего часа) / разговор был / недозвон / не трогали. */
export function bucketOf(workMin: number, agg: { outSince: boolean; talkSince: boolean } | undefined): Bucket {
  if (workMin <= STALE_AFTER_WORK_MIN) return 'fresh';
  if (agg?.talkSince) return 'talked';
  if (agg?.outSince) return 'noAnswer';
  return 'untouched';
}


// ── агрегаты (чистые — общие для экрана и бота) ─────────────────────────────────────────────────────────────────

export interface UnprocSummary { total: number; over1h: number; untouched: number; noAnswer: number; talked: number }
export function summarizeUnproc(list: CUnprocDeal[]): UnprocSummary {
  const s = { total: list.length, over1h: 0, untouched: 0, noAnswer: 0, talked: 0 };
  for (const d of list) if (d.bucket !== 'fresh') { s.over1h++; s[d.bucket]++; }
  return s;
}

export function tilesFor(r: ControlReport, keep: (managerId: string) => boolean): CTiles {
  const t = { ...TILE_ZERO };
  t.unprocessed = r.unprocessed.filter(d => keep(d.managerId)).length;
  t.betterPrice = r.betterPrice.filter(d => keep(d.managerId)).length;
  t.logistRequest = r.logistRequest.filter(d => keep(d.managerId)).length;
  for (const [mid, [a, o, s]] of Object.entries(r.callsByManager)) if (keep(mid)) { t.callsAll += a; t.callsOut += o; t.callsSec += s; }
  for (const d of r.salesToday) if (keep(d.managerId)) { t.salesN++; t.salesSum += d.amount; }
  for (const d of r.resToday) if (keep(d.managerId)) { t.resN++; t.resSum += d.amount; }
  return t;
}


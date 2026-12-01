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
}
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
  /** Переведены в бронь в прошлый рабочий день (стадия сейчас — любая). */
  reserveShare: CDeal[];
  priced: CDeal[];
  betterPrice: CDeal[];
  logistRequest: CDeal[];
  salesToday: CDeal[];
  resToday: CDeal[];
  /** Звонки сегодня по менеджерам: [все, исх., секунд разговора]. */
  callsByManager: Record<string, [number, number, number]>;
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


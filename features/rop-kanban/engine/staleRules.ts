// «Висяки» канбана РОПа — чистые правила (без БД): группы колонок, окна свежести, рабочее время, база звонка.
// ТЗ: ai_docs/fresh_docs/tz/2026-12-01_rop-cycles-control.md (решения владельца 01.12: Р1–Р4, Р7–Р11, Р13).
// Отдельный файл — чтобы клиент (вкладка «Висяки») и проверочный скрипт не тянули pg.
import { isWorkingDayJs } from '@/lib/metrics/productionCalendar';

export type StaleGroup = 'unprocessed' | 'priced' | 'repeatNew' | 'sold';

export interface StaleGroupDef {
  key: StaleGroup;
  title: string;
  short: string;
  stages: readonly string[];
  /** Окно свежести (Р11): попала в стадию не раньше, чем N дней назад. unprocessed — особое: сегодня + прошлый рабочий день. */
  windowDays: number;
}

export const STALE_GROUPS: readonly StaleGroupDef[] = [
  // Р3/«Необработанные» канбана: только первичные «Срочно обработать».
  { key: 'unprocessed', title: 'Необработанные (сегодня и прошлый рабочий день)', short: 'Необраб.', stages: ['NEW', 'C1:NEW'], windowDays: 0 },
  // Р3: ЧЛ «Созвонился и озвучил цены» + ЮЛ/B2B «Отправил КП и позвонил» — одна ступень воронки.
  { key: 'priced', title: '«Созвонился и озвучил» / «Отправил КП и позвонил» (≤ 7 дн.)', short: 'Озвучил', stages: ['FINAL_INVOICE', 'C1:FINAL_INVOICE', 'C3:PREPAYMENT_INVOICE'], windowDays: 7 },
  { key: 'repeatNew', title: 'Повторные «Сделка» (≤ 7 дн.)', short: 'Повт.', stages: ['C2:NEW', 'C3:NEW'], windowDays: 7 },
  { key: 'sold', title: 'Продано, не отгружено (≤ 14 дн.)', short: 'Продано', stages: ['2', 'C1:3', 'C2:FINAL_INVOICE', 'C3:1'], windowDays: 14 },
];
export const STALE_GROUP_KEYS = STALE_GROUPS.map(g => g.key);
export const STALE_ALL_STAGES = STALE_GROUPS.flatMap(g => g.stages);
export const groupOfStage = (stageId: string): StaleGroup | null => STALE_GROUPS.find(g => g.stages.includes(stageId))?.key ?? null;

/** Проверки дня (Р9): 12:00 — итог 1-го цикла, 16:00 — 2-го, 17:30 — 3-го. Какие группы идут в отчёт. */
export type CheckKey = 'c12' | 'c16' | 'c1730';
export interface CheckDef { key: CheckKey; title: string; minutes: number; groups: StaleGroup[] }
export const CHECKS: readonly CheckDef[] = [
  { key: 'c12', title: 'Цикл 1 (до 12:00)', minutes: 12 * 60, groups: ['unprocessed', 'sold'] },
  { key: 'c16', title: 'Цикл 2 (до 16:00)', minutes: 16 * 60, groups: ['unprocessed', 'priced'] },
  { key: 'c1730', title: 'Цикл 3 (до 17:30)', minutes: 17 * 60 + 30, groups: ['unprocessed', 'priced', 'repeatNew'] },
];
export const checkByKey = (k: string): CheckDef | null => CHECKS.find(c => c.key === k) ?? null;

/** Висит дольше этого рабочего времени — висяк (решение владельца: «больше 1 часа»). */
export const STALE_AFTER_WORK_MIN = 60;
/** Рабочее окно (Р1): 09:00–18:00 МСК рабочих дней по производственному календарю. */
export const WORK_START_MIN = 9 * 60;
export const WORK_END_MIN = 18 * 60;
/** Кладбище (раз в неделю, понедельник 12:00): стоит в стадии дольше N дней. */
export const CEMETERY_DAYS = 30;

const MSK_OFFSET_MS = 3 * 3600_000;
const DAY_MS = 86_400_000;

/** Дата МСК 'YYYY-MM-DD' момента. */
export function mskDateOf(ms: number): string {
  return new Date(ms + MSK_OFFSET_MS).toISOString().slice(0, 10);
}
/** Момент «дата МСК, минута дня». */
export function mskAtMinutes(date: string, minutes: number): number {
  return Date.parse(`${date}T00:00:00Z`) - MSK_OFFSET_MS + minutes * 60_000;
}
export function mskMinuteOfDay(ms: number): number {
  const d = new Date(ms + MSK_OFFSET_MS);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}
export function isWorkingDate(date: string): boolean {
  const d = new Date(`${date}T00:00:00Z`);
  const dow = d.getUTCDay() || 7;
  return isWorkingDayJs(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), dow);
}
export function addDaysStr(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}
/** Прошлый рабочий день перед датой (до 14 дней назад; праздники — по календарю). */
export function prevWorkingDate(date: string): string {
  let d = addDaysStr(date, -1);
  for (let i = 0; i < 14 && !isWorkingDate(d); i++) d = addDaysStr(d, -1);
  return d;
}

/** Подпись дня «пт, 11.12» (собрание 14.12: в понедельник «вчера» — пятница, подписывать день явно). */
export function dayLabel(date: string): string {
  const wd = new Date(`${date}T12:00:00Z`).toLocaleDateString('ru-RU', { weekday: 'short', timeZone: 'UTC' });
  return `${wd}, ${date.slice(8, 10)}.${date.slice(5, 7)}`;
}

/** Минуты рабочего времени (09–18 МСК рабочих дней) в [from, to). */
export function workingMinutes(fromMs: number, toMs: number): number {
  if (!(toMs > fromMs)) return 0;
  let total = 0;
  let date = mskDateOf(fromMs);
  const last = mskDateOf(toMs);
  for (let i = 0; i < 400; i++) {
    if (isWorkingDate(date)) {
      const a = Math.max(fromMs, mskAtMinutes(date, WORK_START_MIN));
      const b = Math.min(toMs, mskAtMinutes(date, WORK_END_MIN));
      if (b > a) total += (b - a) / 60_000;
    }
    if (date === last) break;
    date = addDaysStr(date, 1);
  }
  return Math.floor(total);
}

/**
 * С какого момента нужен звонок, чтобы сделка считалась прозвоненной (Р2):
 * необработанные и повторные «Сделка» — с попадания в стадию; «Продано» — с начала дня;
 * «Озвучил» — после 12:00 с 12:00 (утренний звонок не закрывает 2-й/3-й цикл), до 12:00 — с начала дня.
 * Сделка, попавшая в стадию позже базы, — с момента попадания.
 */
export function callBaseMs(group: StaleGroup, sinceMs: number, evalMs: number): number {
  const today = mskDateOf(evalMs);
  const dayStart = mskAtMinutes(today, 0);
  let base: number;
  if (group === 'unprocessed' || group === 'repeatNew') base = sinceMs;
  else if (group === 'sold') base = dayStart;
  else base = mskMinuteOfDay(evalMs) >= 12 * 60 ? mskAtMinutes(today, 12 * 60) : dayStart;
  return Math.max(base, sinceMs);
}

/** Сделка в окне свежести своей группы (Р11). */
export function inWindow(group: StaleGroup, sinceMs: number, evalMs: number): boolean {
  if (group === 'unprocessed') return sinceMs >= mskAtMinutes(prevWorkingDate(mskDateOf(evalMs)), 0);
  const def = STALE_GROUPS.find(g => g.key === group)!;
  return sinceMs >= evalMs - def.windowDays * DAY_MS;
}

/** Висяк: в окне, висит > часа рабочего времени от базы звонка, звонка после базы нет. */
export function isStale(group: StaleGroup, sinceMs: number, lastCallMs: number | null, evalMs: number): boolean {
  if (!inWindow(group, sinceMs, evalMs)) return false;
  const base = callBaseMs(group, sinceMs, evalMs);
  if (lastCallMs != null && lastCallMs >= base) return false;
  return workingMinutes(base, evalMs) > STALE_AFTER_WORK_MIN;
}

/**
 * Главная цифра (уточнение владельца 01.12: «сколько необработанных не обработано больше 1 часа»): ВСЕ сделки
 * «Срочно обработать» без окна давности — висят в стадии > 1 рабочего часа, звонка с попадания в стадию нет.
 * Свежие (сегодня + прошлый рабочий день) — подмножество, показываются в скобках, чтобы хвост не маскировал день.
 */
export function isUnprocessedOverdue(sinceMs: number, lastCallMs: number | null, evalMs: number): boolean {
  if (lastCallMs != null && lastCallMs >= sinceMs) return false;
  if (evalMs - sinceMs > 14 * DAY_MS) return true; // за 14 дней рабочий час точно набрался — не крутим календарь годами
  return workingMinutes(sinceMs, evalMs) > STALE_AFTER_WORK_MIN;
}

/** «2 ч 40 мин» / «1 д 3 ч» (рабочих). */
export function fmtWorkAge(min: number): string {
  if (min < 60) return `${min} мин`;
  const h = Math.floor(min / 60), m = min % 60;
  if (h < 9) return m ? `${h} ч ${m} мин` : `${h} ч`;
  const d = Math.floor(h / 9), rh = h % 9;
  return rh ? `${d} раб. дн. ${rh} ч` : `${d} раб. дн.`;
}

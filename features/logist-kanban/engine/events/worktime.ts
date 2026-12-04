// Рабочее время для циклов и SLA — методика Пульта снабжения (lib/supplyPanel/calc.ts): будни 09:00–18:00 МСК
// без праздников (HOLIDAYS там же). Своя копия тонких обёрток черновика (engine/requests/worktime.ts): черновик
// уйдёт в сессию уборки, модуль событий от него не зависит.
import { HOLIDAYS, WORK_FROM, WORK_TO, isoOfDay, weekdayOfDay, workHours } from '@/lib/supplyPanel/calc';

const MSK = 3 * 3600;

export type When = Date | string | number;

/** Момент → секунды «наивного МСК», как ждёт workHours(). */
export function mskSec(d: When): number {
  return Math.floor(new Date(d).getTime() / 1000) + MSK;
}
const fromMskSec = (s: number): Date => new Date((s - MSK) * 1000);
const isWorkday = (day: number) => weekdayOfDay(day) < 5 && !HOLIDAYS.has(isoOfDay(day));

/** Рабочие часы между a и b (0, если b ≤ a или чего-то нет); округление до 0.001. */
export function workHoursBetween(a: When | null | undefined, b: When | null | undefined): number {
  if (a == null || b == null || a === '' || b === '') return 0;
  return workHours(mskSec(a), mskSec(b));
}

/** Момент, когда от start пройдёт hours рабочих часов. */
export function addWorkHours(start: When, hours: number): Date {
  let left = Math.max(0, hours) * 3600;
  let t = mskSec(start);
  for (let guard = 0; guard < 4000; guard++) {
    const day = Math.floor(t / 86400);
    const lo = day * 86400 + WORK_FROM * 3600, hi = day * 86400 + WORK_TO * 3600;
    if (isWorkday(day) && t < hi) {
      const from = Math.max(t, lo);
      if (from + left <= hi) return fromMskSec(from + left);
      left -= hi - from;
    }
    t = (day + 1) * 86400;
  }
  return fromMskSec(t);
}

/** Остаток до дедлайна в рабочих часах; отрицательный — просрочка. Округление до 0.01. */
export function workHoursLeft(deadline: When, now: When): number {
  const d = new Date(deadline).getTime(), n = new Date(now).getTime();
  const h = d >= n ? workHoursBetween(n, d) : -workHoursBetween(d, n);
  return Math.round(h * 100) / 100;
}

/** Рабочие часы МСК сейчас (для частоты опроса). */
export function isWorkTimeNow(now: When = Date.now()): boolean {
  const s = mskSec(now);
  const day = Math.floor(s / 86400);
  const sec = s - day * 86400;
  return isWorkday(day) && sec >= WORK_FROM * 3600 && sec < WORK_TO * 3600;
}

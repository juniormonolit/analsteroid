// Чистые функции переносов срока (собрание 03.12 п.3) — без БД, их проверяет npm run test:tasker.

const MSK = 3 * 3600_000;
const DAY = 86_400_000;
const mskYmd = (ms: number) => new Date(ms + MSK).toISOString().slice(0, 10);

/** Рабочие дни (пн–пт, МСК) между двумя моментами: со дня после `from` по день `to` включительно.
 *  Отрицательное — срок перенесли раньше. Праздники не учитываем (производственного календаря в Задачнике нет). */
export function workDaysBetween(fromIso: string, toIso: string): number {
  const a = Date.parse(`${mskYmd(Date.parse(fromIso))}T00:00:00Z`);
  const b = Date.parse(`${mskYmd(Date.parse(toIso))}T00:00:00Z`);
  if (a === b) return 0;
  const sign = b > a ? 1 : -1;
  const [lo, hi] = sign > 0 ? [a, b] : [b, a];
  let n = 0;
  for (let d = lo + DAY; d <= hi; d += DAY) {
    const wd = new Date(d).getUTCDay();
    if (wd !== 0 && wd !== 6) n++;
  }
  return sign * n;
}

/** Значение срока из истории Битрикса: unix-секунды (строкой или числом) или дата строкой. */
export function bxHistoryDate(v: string | number | null | undefined): string | null {
  if (v === null || v === undefined || v === '' || v === '0' || v === 0) return null;
  if (typeof v === 'number' || /^\d{9,11}$/.test(String(v))) return new Date(Number(v) * 1000).toISOString();
  const ms = Date.parse(String(v));
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

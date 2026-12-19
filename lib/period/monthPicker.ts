// Расчёт дат для режима «Месяцы» в пикере периода отчётов (задача 19.12, мокап согласован
// владельцем: «добавить быстрый выбор не только дат, но и месяцев»). Чистые функции от
// `today` — без обращения к «сейчас», чтобы тест мог проверить границы месяцев, високосный
// февраль, кварталы, диапазон через год и обрезку до сегодня (scripts/assert-month-picker.ts).
import { endOfDay, endOfMonth, isAfter, isSameDay, startOfDay } from 'date-fns';
import type { DateRange } from './index';

/** Месяц: год и номер 0..11 (как Date.getMonth). */
export interface YearMonth { y: number; m: number }

export const ymIndex = (a: YearMonth): number => a.y * 12 + a.m;
export const ymOf = (d: Date): YearMonth => ({ y: d.getFullYear(), m: d.getMonth() });
const fromIndex = (i: number): YearMonth => ({ y: Math.floor(i / 12), m: ((i % 12) + 12) % 12 });

/** Месяц целиком в будущем — в сетке неактивен (текущий месяц активен, он обрезается до сегодня). */
export function isFutureMonth(a: YearMonth, today: Date): boolean {
  return ymIndex(a) > ymIndex(ymOf(today));
}

/** Правая граница не дальше конца сегодняшнего дня. */
function clipToToday(to: Date, today: Date): Date {
  const limit = endOfDay(today);
  return isAfter(to, limit) ? limit : to;
}

/** Диапазон «с 1-го числа месяца a по последнее число месяца b» (порядок кликов не важен),
 *  правая граница обрезана до сегодня. */
export function monthSpanRange(a: YearMonth, b: YearMonth, today: Date): DateRange {
  const [lo, hi] = ymIndex(a) <= ymIndex(b) ? [a, b] : [b, a];
  return {
    from: startOfDay(new Date(lo.y, lo.m, 1)),
    to: clipToToday(endOfMonth(new Date(hi.y, hi.m, 1)), today),
  };
}

/** Квартал q (1..4) года y; текущий — до сегодня. */
export function quarterRange(y: number, q: 1 | 2 | 3 | 4, today: Date): DateRange {
  const first = (q - 1) * 3;
  return monthSpanRange({ y, m: first }, { y, m: first + 2 }, today);
}

/** Весь год y; текущий — до сегодня. */
export function yearRange(y: number, today: Date): DateRange {
  return monthSpanRange({ y, m: 0 }, { y, m: 11 }, today);
}

/** Квартал/год неактивен, если начинается в будущем. */
export function isFutureQuarter(y: number, q: 1 | 2 | 3 | 4, today: Date): boolean {
  return isFutureMonth({ y, m: (q - 1) * 3 }, today);
}

/**
 * Сравнение для выбора месяцами — та же календарная семантика, что у быстрых пресетов
 * (задача владельца 10.07: «сравнительный должен не хвостик подгружать, а тоже месяц»):
 * столько же ЦЕЛЫХ месяцев сразу перед выбранными. Март → февраль целиком; II кв → I кв;
 * 2025 год → 2024; ноябрь 2025–февраль 2026 → июль–октябрь 2025. Текущий месяц,
 * обрезанный до сегодня, сравнивается с предыдущим целиком — как «Этот месяц».
 */
export function monthSpanComparison(a: YearMonth, b: YearMonth): DateRange {
  const lo = Math.min(ymIndex(a), ymIndex(b));
  const hi = Math.max(ymIndex(a), ymIndex(b));
  const n = hi - lo + 1;
  const pFrom = fromIndex(lo - n);
  const pTo = fromIndex(lo - 1);
  return {
    from: startOfDay(new Date(pFrom.y, pFrom.m, 1)),
    to: endOfMonth(new Date(pTo.y, pTo.m, 1)),
  };
}

/** Если диапазон — целые месяцы (с 1-го по последнее число, либо текущий месяц по сегодня),
 *  вернуть крайние месяцы — для подсветки в сетке. Иначе null (произвольные дни). */
export function rangeAsMonthSpan(range: DateRange, today: Date): { from: YearMonth; to: YearMonth } | null {
  if (range.from.getDate() !== 1) return null;
  const to = range.to;
  const isMonthEnd = isSameDay(to, endOfMonth(to));
  const isTodayInCurrent = isSameDay(to, today);
  if (!isMonthEnd && !isTodayInCurrent) return null;
  const a = ymOf(range.from), b = ymOf(to);
  if (ymIndex(a) > ymIndex(b)) return null;
  return { from: a, to: b };
}

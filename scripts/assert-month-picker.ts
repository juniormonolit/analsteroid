// Режим «Месяцы» пикера периода отчётов (задача 19.12): расчёт диапазонов дат.
// Проверяет реальный код lib/period/monthPicker.ts и новые пресеты lib/period.
// Запуск: npm run test:month-picker
import assert from 'node:assert/strict';
import { endOfDay, isSameDay } from 'date-fns';
import {
  monthSpanRange, quarterRange, yearRange, monthSpanComparison, isFutureMonth,
  isFutureQuarter, rangeAsMonthSpan,
} from '../lib/period/monthPicker.ts';
import { applyPreset, calendarComparisonForPreset, PRESET_LABELS } from '../lib/period/index.ts';

let passed = 0;
const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);
function range(label: string, r: { from: Date; to: Date }, from: Date, to: Date) {
  assert.ok(isSameDay(r.from, from), `${label}: from ${r.from.toDateString()} ≠ ${from.toDateString()}`);
  assert.ok(isSameDay(r.to, to), `${label}: to ${r.to.toDateString()} ≠ ${to.toDateString()}`);
  assert.equal(r.from.getHours(), 0, `${label}: from — начало дня`);
  assert.equal(r.to.getHours(), 23, `${label}: to — конец дня`);
  assert.equal(r.to.getMinutes(), 59, `${label}: to — конец дня`);
  passed++;
}

const TODAY = d(2026, 12, 19);

// Границы месяцев.
range('январь', monthSpanRange({ y: 2026, m: 0 }, { y: 2026, m: 0 }, TODAY), d(2026, 1, 1), d(2026, 1, 31));
range('апрель (30 дней)', monthSpanRange({ y: 2026, m: 3 }, { y: 2026, m: 3 }, TODAY), d(2026, 4, 1), d(2026, 4, 30));
// Февраль: обычный и високосный.
range('февраль 2026', monthSpanRange({ y: 2026, m: 1 }, { y: 2026, m: 1 }, TODAY), d(2026, 2, 1), d(2026, 2, 28));
range('февраль 2024 (високосный)', monthSpanRange({ y: 2024, m: 1 }, { y: 2024, m: 1 }, TODAY), d(2024, 2, 1), d(2024, 2, 29));
range('февраль 2028 (високосный)', monthSpanRange({ y: 2028, m: 1 }, { y: 2028, m: 1 }, d(2028, 12, 31)), d(2028, 2, 1), d(2028, 2, 29));

// Диапазон двумя кликами — порядок не важен; через границу года.
range('март–май', monthSpanRange({ y: 2026, m: 2 }, { y: 2026, m: 4 }, TODAY), d(2026, 3, 1), d(2026, 5, 31));
range('май–март (обратный порядок)', monthSpanRange({ y: 2026, m: 4 }, { y: 2026, m: 2 }, TODAY), d(2026, 3, 1), d(2026, 5, 31));
range('ноя 2025 – фев 2026', monthSpanRange({ y: 2025, m: 10 }, { y: 2026, m: 1 }, TODAY), d(2025, 11, 1), d(2026, 2, 28));

// Обрезка до сегодня: текущий месяц, текущий квартал, текущий год.
range('текущий месяц до сегодня', monthSpanRange({ y: 2026, m: 11 }, { y: 2026, m: 11 }, TODAY), d(2026, 12, 1), TODAY);
range('окт–дек до сегодня', monthSpanRange({ y: 2026, m: 9 }, { y: 2026, m: 11 }, TODAY), d(2026, 10, 1), TODAY);
range('IV кв текущий', quarterRange(2026, 4, TODAY), d(2026, 10, 1), TODAY);
range('2026 год текущий', yearRange(2026, TODAY), d(2026, 1, 1), TODAY);
// Последний день месяца — сегодня: обрезка совпадает с концом месяца.
range('сегодня = 30 апреля', monthSpanRange({ y: 2026, m: 3 }, { y: 2026, m: 3 }, d(2026, 4, 30)), d(2026, 4, 1), d(2026, 4, 30));

// Кварталы и год целиком.
range('I кв', quarterRange(2026, 1, TODAY), d(2026, 1, 1), d(2026, 3, 31));
range('II кв', quarterRange(2026, 2, TODAY), d(2026, 4, 1), d(2026, 6, 30));
range('III кв', quarterRange(2026, 3, TODAY), d(2026, 7, 1), d(2026, 9, 30));
range('I кв 2024 (високосный)', quarterRange(2024, 1, TODAY), d(2024, 1, 1), d(2024, 3, 31));
range('2025 год', yearRange(2025, TODAY), d(2025, 1, 1), d(2025, 12, 31));

// Будущее неактивно, текущий месяц/квартал — активен.
const SUMMER = d(2026, 7, 15);
assert.equal(isFutureMonth({ y: 2026, m: 6 }, SUMMER), false, 'июль при сегодня в июле — активен');
assert.equal(isFutureMonth({ y: 2026, m: 7 }, SUMMER), true, 'август — будущий');
assert.equal(isFutureMonth({ y: 2027, m: 0 }, SUMMER), true, 'следующий год — будущий');
assert.equal(isFutureMonth({ y: 2025, m: 11 }, SUMMER), false, 'прошлый год — активен');
assert.equal(isFutureQuarter(2026, 3, SUMMER), false, 'III кв при сегодня в июле — активен');
assert.equal(isFutureQuarter(2026, 4, SUMMER), true, 'IV кв — будущий');
passed += 6;

// Сравнение: столько же целых месяцев перед выбранными.
range('сравнение: март → февраль', monthSpanComparison({ y: 2026, m: 2 }, { y: 2026, m: 2 }), d(2026, 2, 1), d(2026, 2, 28));
range('сравнение: январь → декабрь прошлого года', monthSpanComparison({ y: 2026, m: 0 }, { y: 2026, m: 0 }), d(2025, 12, 1), d(2025, 12, 31));
range('сравнение: март 2024 → високосный февраль', monthSpanComparison({ y: 2024, m: 2 }, { y: 2024, m: 2 }), d(2024, 2, 1), d(2024, 2, 29));
range('сравнение: II кв → I кв', monthSpanComparison({ y: 2026, m: 3 }, { y: 2026, m: 5 }), d(2026, 1, 1), d(2026, 3, 31));
range('сравнение: 2025 → 2024', monthSpanComparison({ y: 2025, m: 0 }, { y: 2025, m: 11 }), d(2024, 1, 1), d(2024, 12, 31));
range('сравнение: ноя 2025–фев 2026 → июл–окт 2025', monthSpanComparison({ y: 2025, m: 10 }, { y: 2026, m: 1 }), d(2025, 7, 1), d(2025, 10, 31));

// Подсветка сетки по уже выбранному значению.
const span = rangeAsMonthSpan(monthSpanRange({ y: 2025, m: 10 }, { y: 2026, m: 1 }, TODAY), TODAY);
assert.deepEqual(span, { from: { y: 2025, m: 10 }, to: { y: 2026, m: 1 } }, 'целые месяцы распознаются');
assert.deepEqual(rangeAsMonthSpan(monthSpanRange({ y: 2026, m: 11 }, { y: 2026, m: 11 }, TODAY), TODAY),
  { from: { y: 2026, m: 11 }, to: { y: 2026, m: 11 } }, 'текущий месяц по сегодня распознаётся');
assert.equal(rangeAsMonthSpan({ from: d(2026, 3, 2), to: endOfDay(d(2026, 3, 31)) }, TODAY), null, 'не с 1-го — не месяцы');
assert.equal(rangeAsMonthSpan({ from: d(2026, 3, 1), to: endOfDay(d(2026, 3, 15)) }, TODAY), null, 'середина месяца — не месяцы');
passed += 4;

// Новые пресеты «Прошлый квартал»/«Прошлый год» — целиком, сравнение на шаг назад.
const lq = applyPreset('last_quarter');
assert.equal(lq.from.getDate(), 1, 'прошлый квартал с 1-го');
assert.equal(lq.from.getMonth() % 3, 0, 'прошлый квартал — с начала квартала');
assert.equal(lq.to.getMonth() - lq.from.getMonth(), 2, 'прошлый квартал — 3 месяца');
const lqc = calendarComparisonForPreset('last_quarter');
assert.equal(lqc.to.getTime() < lq.from.getTime(), true, 'сравнение прошлого квартала — раньше него');
assert.equal((lq.from.getFullYear() * 12 + lq.from.getMonth()) - (lqc.from.getFullYear() * 12 + lqc.from.getMonth()), 3, 'сравнение — квартал перед ним');
const ly = applyPreset('last_year');
assert.equal(ly.from.getMonth(), 0, 'прошлый год с января');
assert.equal(ly.to.getMonth(), 11, 'прошлый год по декабрь');
assert.equal(ly.to.getDate(), 31, 'прошлый год по 31 декабря');
assert.equal(calendarComparisonForPreset('last_year').from.getFullYear(), ly.from.getFullYear() - 1, 'сравнение прошлого года — позапрошлый');
assert.equal(PRESET_LABELS.last_quarter, 'Прошлый квартал');
assert.equal(PRESET_LABELS.last_year, 'Прошлый год');
passed += 11;

console.log(`OK month picker: ${passed} проверок`);

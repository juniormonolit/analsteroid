// Задачник, «Резюме по менеджеру» (собрание 14.12, п.6 (b)): период сравнения, отклонение от отдела, порядок
// «худшие первыми». npm run test:tasker (без БД).
import assert from 'node:assert/strict';
import { fmtGap, gapOf, lastFullMonth, pickWeak } from '../features/tasker/managerSummaryCore';
import type { TaskerSummaryMetric } from '../features/tasker/types';

// Последний полный месяц
assert.deepEqual(lastFullMonth('2026-12-14'), { from: '2026-11-01', to: '2026-11-30' });
assert.deepEqual(lastFullMonth('2027-01-01'), { from: '2026-12-01', to: '2026-12-31' });
assert.deepEqual(lastFullMonth('2028-03-10'), { from: '2028-02-01', to: '2028-02-29' });

// Проценты — п.п., со знаком «+ лучше»
assert.deepEqual(gapOf(20, 23.2, 'percent', true), { gap: -3.2, unit: 'pp' });
// Меньше = лучше разворачивает знак
assert.deepEqual(gapOf(20, 23.2, 'percent', false), { gap: 3.2, unit: 'pp' });
// Суммы — % от отдела
assert.deepEqual(gapOf(44_800, 64_000, 'money', true), { gap: -30, unit: 'pct' });
// Сравнить не с чем
assert.equal(gapOf(null, 10, 'percent', true).gap, null);
assert.equal(gapOf(10, 0, 'money', true).gap, null);

const m = (id: string, value: number, dept: number, format: TaskerSummaryMetric['format'] = 'percent', enough = true): TaskerSummaryMetric => {
  const g = gapOf(value, dept, format, true);
  return { metricId: id, label: id, format, higherIsBetter: true, value, deptAvg: dept, gap: g.gap, gapUnit: g.unit, enoughData: enough };
};
const weak = pickWeak([
  m('cr_small', 9, 10),               // −1 п.п. от 10 → −10 %
  m('check', 44_800, 64_000, 'money'), // −30 %
  m('cr_big', 20, 40),                 // −20 п.п. от 40 → −50 %
  m('better', 30, 20),                 // лучше отдела — не проседает
  m('noise', 19.8, 20),                // −0,2 п.п. — шум
  m('few', 1, 50, 'percent', false),   // мало данных — не берём
]);
assert.deepEqual(weak.map(x => x.metricId), ['cr_big', 'check', 'cr_small']);
assert.equal(pickWeak([m('a', 1, 10), m('b', 2, 10), m('c', 3, 10)], 2).length, 2);

assert.equal(fmtGap(-3.2, 'pp'), '−3,2 п.п.');
assert.equal(fmtGap(-30, 'pct'), '−30 %');
assert.equal(fmtGap(1.5, 'pp'), '+1,5 п.п.');
assert.equal(fmtGap(null, 'pp'), '—');

console.log('assert-tasker-manager-summary: OK');

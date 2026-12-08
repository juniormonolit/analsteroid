// Задачник: вкладка «Аналитика» — чистый расчёт (engine/analyticsCore.ts). npm run test:tasker
import assert from 'node:assert/strict';
import type { AnaTaskInput } from '../features/tasker/analyticsTypes';
import { computeAnalytics, effectOf, goalReachedOf, onTimeOf, overdueOf } from '../features/tasker/engine/analyticsCore';

const msk = (ymd: string, hm = '19:00') => new Date(Date.parse(`${ymd}T${hm}:00+03:00`)).toISOString();
const NOW = Date.parse(msk('2026-12-08', '12:00'));
const P = (id: number, name = `#${id}`) => ({ id, name });

const base: AnaTaskInput = {
  id: 1, title: 't', kind: 'practice', metricId: 'cr', metricLabel: 'CR', format: 'percent', higherIsBetter: true,
  manager: P(1101), rop: P(501), director: P(400), creator: P(501), executor: P(501),
  status: 'new', createdAt: msk('2026-12-01', '10:00'), deadline: msk('2026-12-05'), submittedAt: null, acceptedAt: null,
  returns: 0, noReport: false, before: 10, now: null, nowSource: null, target: 12, verdict: null,
};
const T = (o: Partial<AnaTaskInput>): AnaTaskInput => ({ ...base, ...o });

// ── эффект: шум 2 % от исходного, направление метрики
assert.equal(effectOf(T({ before: 10, now: 10.1 })), 'same');
assert.equal(effectOf(T({ before: 10, now: 10.3 })), 'up');
assert.equal(effectOf(T({ before: 10, now: 9.7 })), 'down');
assert.equal(effectOf(T({ before: 10, now: 9.7, higherIsBetter: false })), 'up');
// нет данных — не ноль
assert.equal(effectOf(T({ before: null, now: 5 })), 'nodata');
assert.equal(effectOf(T({ before: 10, now: null })), 'nodata');
assert.equal(effectOf(T({ before: 0, now: 0 })), 'same');

// ── цель: замеренная — по вердикту; открытая — правило планки verdictOf
assert.equal(goalReachedOf(T({ now: 13, nowSource: 'measured', verdict: 'improved' })), false);
assert.equal(goalReachedOf(T({ now: 11, nowSource: 'measured', verdict: 'achieved' })), true);
assert.equal(goalReachedOf(T({ now: 12, nowSource: 'current' })), true);
assert.equal(goalReachedOf(T({ now: 11.9, nowSource: 'current' })), false);
assert.equal(goalReachedOf(T({ target: null, now: 20 })), null);
assert.equal(goalReachedOf(T({ now: null })), null);
// цель хуже исходного (старая задача): удержание не засчитывается — планка исходное значение
assert.equal(goalReachedOf(T({ before: 15, target: 12, now: 14, nowSource: 'current' })), false);
assert.equal(goalReachedOf(T({ before: 15, target: 12, now: 15, nowSource: 'current' })), true);

// ── срок
const doneOnTime = T({ status: 'done', submittedAt: msk('2026-12-04') });
assert.ok(onTimeOf(doneOnTime, NOW) && !overdueOf(doneOnTime, NOW));
const doneLate = T({ status: 'done', submittedAt: msk('2026-12-06') });
assert.ok(!onTimeOf(doneLate, NOW) && overdueOf(doneLate, NOW));
// открытая, срок прошёл — просрочена; срок впереди — нет
assert.ok(overdueOf(T({ status: 'in_progress' }), NOW));
assert.ok(!overdueOf(T({ status: 'in_progress', deadline: msk('2026-12-10') }), NOW));
// сдана вовремя и ждёт приёмки — не просрочка, но и не «выполнено в срок»
const review = T({ status: 'review', submittedAt: msk('2026-12-04') });
assert.ok(!overdueOf(review, NOW) && !onTimeOf(review, NOW));

// ── свод
const tasks: AnaTaskInput[] = [
  T({ id: 1, status: 'result', submittedAt: msk('2026-12-04'), acceptedAt: msk('2026-12-04', '23:00'), before: 10, now: 12.5, nowSource: 'measured', verdict: 'achieved' }),
  T({ id: 2, status: 'done', submittedAt: msk('2026-12-06'), acceptedAt: msk('2026-12-07', '00:00'), returns: 2, before: 10, now: 9, nowSource: 'current', noReport: true }),
  T({ id: 3, status: 'in_progress', creator: P(400), returns: 1, before: null, now: 11, nowSource: 'current' }),
  T({ id: 4, kind: 'deal', status: 'review', manager: P(1102), executor: P(1102), submittedAt: msk('2026-12-03'), before: null, target: null }),
  T({ id: 5, kind: 'theory', status: 'new', deadline: msk('2026-12-10'), executor: P(610), creator: P(610), before: 10, now: 10, nowSource: 'current' }),
];
const r = computeAnalytics(tasks, NOW, 'manager');
assert.equal(r.totals.created, 5);
assert.equal(r.totals.done, 2);
assert.equal(r.totals.onTime, 1);
assert.equal(r.totals.overdue, 2); // 2 (сдана поздно), 3 (открыта, срок прошёл)
assert.equal(r.totals.returned, 2);
assert.equal(r.totals.noReport, 1);
assert.equal(r.totals.accepted, 2);
assert.equal(r.totals.avgAcceptHours, 4.5); // (4 ч + 5 ч) / 2
const rop = r.creators.find(c => c.person.id === 501)!;
assert.equal(rop.role, 'rop');
assert.equal(rop.created, 3);
assert.equal(rop.returns, 2);
assert.deepEqual(rop.ids.overdue, [2]);
assert.equal(r.creators.find(c => c.person.id === 400)!.role, 'director');
assert.equal(r.creators.find(c => c.person.id === 610)!.role, 'other');
// эффект — без задачи по сделке
assert.equal(r.totals.effect.tasks, 4);
assert.deepEqual([r.totals.effect.up, r.totals.effect.same, r.totals.effect.down, r.totals.effect.nodata], [1, 1, 1, 1]);
assert.deepEqual([r.totals.effect.goal, r.totals.effect.goalMissed, r.totals.effect.measured], [1, 3, 1]);
assert.deepEqual(r.effect.byKind.map(k => [k.key, k.tasks]), [['practice', 3], ['theory', 1]]);
assert.equal(r.tasks['4'].effect, null);
// строки по исполнителю: задача по сделке — у менеджера-исполнителя
const byExec = computeAnalytics(tasks, NOW, 'executor');
assert.deepEqual(byExec.executors.map(e => [e.person.id, e.received]), [[501, 3], [1102, 1], [610, 1]]);

console.log('tasker analytics: ok');

/**
 * Assert-скрипт: «День РОПа» — склейка «комментарий + действие» (собрание 30.11, ТЗ tz/2026-11-30_big-brother.md, п. 2).
 * Без БД: mergeComments — чистая функция.
 * Запуск: node --experimental-strip-types --import ./scripts/ts-resolve-register.mjs scripts/assert-rop-day-merge.ts
 */
import assert from 'node:assert/strict';
import { mergeComments } from '../features/big-brother/engine/rop/merge.ts';

type It = Parameters<typeof mergeComments>[0][number];
const base = (o: Partial<It>): It => ({
  key: o.key ?? Math.random().toString(), at: '2026-11-30T10:00:00.000Z', kind: 'kanban', title: 'x', detail: 'Задача',
  service: 'big', via: 'mono', who: null, links: [], dealId: '1', taskId: '100', ...o,
});

// 1. Возврат + комментарий в ту же минуту → одна строка с текстом.
let r = mergeComments([
  base({ key: 'c', at: '2026-11-30T10:00:10.000Z', comment: { text: 'где КП?' }, title: 'Канбан больших: комментарий' }),
  base({ key: 'r', at: '2026-11-30T10:00:40.000Z', kind: 'task_return', title: 'Вернул на доработку — Большие чеки' }),
]);
assert.equal(r.length, 1);
assert.equal(r[0].key, 'r');
assert.equal(r[0].title, 'Вернул на доработку — Большие чеки: «где КП?»');

// 2. Комментарий через 5 минут — не склеивается.
r = mergeComments([
  base({ key: 'r', at: '2026-11-30T10:00:00.000Z', kind: 'task_return' }),
  base({ key: 'c', at: '2026-11-30T10:05:00.000Z', comment: { text: 'ещё' } }),
]);
assert.equal(r.length, 2);

// 3. Другая задача — не склеивается.
r = mergeComments([
  base({ key: 'r', kind: 'task_return', taskId: '100' }),
  base({ key: 'c', taskId: '200', comment: { text: 't' } }),
]);
assert.equal(r.length, 2);

// 4. Старое событие без текста — «с комментарием».
r = mergeComments([
  base({ key: 'a', kind: 'task_accept', title: 'Принял' }),
  base({ key: 'c', at: '2026-11-30T10:01:30.000Z', comment: { text: null } }),
]);
assert.equal(r.length, 1);
assert.equal(r[0].title, 'Принял: с комментарием');

// 5. Комментарий цепляется к ближайшему действию, второе действие нетронуто.
r = mergeComments([
  base({ key: 'a1', at: '2026-11-30T10:00:00.000Z', kind: 'task_set', title: 'Поставил' }),
  base({ key: 'c', at: '2026-11-30T10:01:50.000Z', comment: { text: 'срочно' } }),
  base({ key: 'a2', at: '2026-11-30T10:02:00.000Z', kind: 'task_return', title: 'Вернул' }),
]);
assert.deepEqual(r.map(x => x.title), ['Поставил', 'Вернул: «срочно»']);

// 6. Два комментария к одному действию.
r = mergeComments([
  base({ key: 'c1', at: '2026-11-30T09:59:30.000Z', comment: { text: 'раз' } }),
  base({ key: 'r', kind: 'task_return', title: 'Вернул' }),
  base({ key: 'c2', at: '2026-11-30T10:00:20.000Z', comment: { text: 'два' } }),
]);
assert.deepEqual(r.map(x => x.title), ['Вернул: «раз / два»']);

console.log('assert-rop-day-merge: ok');

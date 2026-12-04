/**
 * Assert-скрипт: «День РОПа», собрание 03.12 (ТЗ tz/2026-12-03_big-brother.md, пп. 1, 2, 4). Без БД — чистые функции:
 * пакеты робота (splitRobotBatches), чистка переходов Битрикса (dedupeTransitions), склейка ленты (foldRuns).
 * Запуск: node --experimental-strip-types --import ./scripts/ts-resolve-register.mjs scripts/assert-rop-day-0312.ts
 */
import assert from 'node:assert/strict';
import { dedupeTransitions, splitRobotBatches, type BxTransition } from '../features/big-brother/engine/rop/robot.ts';
import { foldRuns } from '../features/big-brother/engine/rop/merge.ts';
import type { RopDayItem, RopTask } from '../features/big-brother/engine/rop/types.ts';

const task = (id: number, at: string, o: Partial<RopTask> = {}): RopTask => ({
  key: `bx:${id}`, service: 'big', via: 'direct', creatorId: '1860', assigneeId: null, createdAt: `2026-12-03T${at}Z`,
  bitrixTaskId: id, status: 2, closedAt: null, closedBy: null, deadlineAt: null, verdict: null, ...o,
});

// 1. 19 задач в 06:01:0x — пакет робота; одна в 10:00 — ручная.
const batch = Array.from({ length: 19 }, (_, i) => task(183955 + i, `06:01:${String(i * 2).padStart(2, '0')}.000`));
let r = splitRobotBatches([...batch, task(1, '10:00:00.000')]);
assert.equal(r.auto.length, 19);
assert.ok(r.auto.every(t => t.auto));
assert.deepEqual(r.manual.map(t => t.bitrixTaskId), [1]);

// 2. Две подряд за секунды — не пакет (порог 3); три с разрывом 30 с — не пакет.
r = splitRobotBatches([task(1, '06:00:00.000'), task(2, '06:00:05.000')]);
assert.equal(r.auto.length, 0);
r = splitRobotBatches([task(1, '06:00:00.000'), task(2, '06:00:30.000'), task(3, '06:01:00.000')]);
assert.equal(r.auto.length, 0);

// 3. Разные постановщики / сервисы пакет не складывают.
r = splitRobotBatches([task(1, '06:00:00.000'), task(2, '06:00:01.000', { creatorId: '2' }), task(3, '06:00:02.000', { service: 'repeat' })]);
assert.equal(r.auto.length, 0);

// 4. Переходы: след кнопки Монолитики (±10 мин) и повтор события отбрасываются.
const tr = (taskId: string, at: string, o: Partial<BxTransition> = {}): BxTransition => ({
  actor: '1860', taskId, at: `2026-12-03T${at}Z`, kind: 'return', toId: null, groupId: 74, dealId: null, title: null,
  responsibleId: '5', responsibleName: null, ...o,
});
const mono = new Map([['100', [Date.parse('2026-12-03T08:00:00Z')]]]);
const d = dedupeTransitions([
  tr('100', '08:03:00.000'),              // след кнопки — нет
  tr('200', '08:05:00.000'),
  tr('200', '08:05:30.000'),              // повтор события — нет
  tr('200', '09:30:00.000'),              // второй возврат той же задачи через час — да
  tr('300', '08:06:00.000', { kind: 'reassign', toId: '7' }),
], mono);
assert.deepEqual(d.map(x => `${x.taskId}@${x.at.slice(11, 16)}`), ['200@08:05', '300@08:06', '200@09:30']);

// 5. foldRuns: пакет по разным задачам ≤ 2 мин → одна строка; другое событие между — разрыв.
const it = (key: string, at: string, o: Partial<RopDayItem> = {}): RopDayItem => ({
  key, at: `2026-12-03T${at}Z`, kind: 'auto', title: 'Автозадача', detail: null, service: 'big', via: 'direct', who: null,
  links: [], dealId: null, taskId: key, ...o,
});
let f = foldRuns([it('a', '06:01:00.000'), it('b', '06:01:02.000'), it('c', '06:02:30.000'), it('x', '06:03:00.000', { kind: 'task_set', title: 'Поставил' }), it('d', '06:03:10.000')]);
assert.equal(f.length, 3);
assert.equal(f[0].runOf?.length, 3);
assert.equal(f[2].runOf, undefined);

// 6. Тот же вид по той же задаче подряд — склейка при любом разрыве («смотрел 4 раза, 09:10–09:40»).
f = foldRuns([
  it('1', '06:10:00.000', { kind: 'kanban', title: 'Канбан больших: заметка', taskId: '9' }),
  it('2', '06:25:00.000', { kind: 'kanban', title: 'Канбан больших: заметка', taskId: '9' }),
  it('3', '06:40:00.000', { kind: 'kanban', title: 'Канбан больших: заметка', taskId: '9' }),
  it('4', '06:55:00.000', { kind: 'kanban', title: 'Канбан больших: заметка', taskId: '10' }),
]);
assert.equal(f.length, 2);
assert.equal(f[0].runOf?.length, 3);

// 7. Разборы и собрания не склеиваются.
f = foldRuns([it('m1', '07:00:00.000', { kind: 'gathering', title: 'Собрание' }), it('m2', '07:00:30.000', { kind: 'gathering', title: 'Собрание' })]);
assert.equal(f.length, 2);

console.log('assert-rop-day-0312: OK');

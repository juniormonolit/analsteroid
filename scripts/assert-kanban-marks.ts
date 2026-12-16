// «Недавние» и «Избранное» канбанов (16.12): разбор запроса, переходы, разбиение на списки, подписи времени.
// npm run test:kanban-marks
import assert from 'node:assert/strict';
import { applyMark, MarksInputError, parseMarksPost, splitMarks, whenLabel, type TaskMark } from '../features/kanban-marks/engine/core';

// Разбор POST: доска, id, действие; заголовок чистится и обрезается.
assert.deepEqual(parseMarksPost({ board: 'big', taskId: '173723', op: 'open', title: '  Газобетон \n | 300 тыс ' }),
  { board: 'big', taskId: 173723, op: 'open', title: 'Газобетон | 300 тыс' });
for (const bad of [{ board: 'tasker', taskId: 1, op: 'open' }, { board: 'big', taskId: -1, op: 'open' }, { board: 'big', taskId: 1.5, op: 'fav' },
  { board: 'repeat', taskId: 1, op: 'delete' }, null]) assert.throws(() => parseMarksPost(bad), MarksInputError);
assert.equal(parseMarksPost({ board: 'repeat', taskId: 5, op: 'fav', title: 'x'.repeat(500) }).title?.length, 160);

// Переходы: open поднимает наверх, fav не сбрасывает время избранного, unfav без истории — запись уходит.
const t = (h: number) => `2026-12-16T${String(h).padStart(2, '0')}:00:00.000Z`;
let rows: TaskMark[] = [];
rows = applyMark(rows, { board: 'big', taskId: 1, op: 'open', title: 'Первая' }, t(8));
rows = applyMark(rows, { board: 'big', taskId: 2, op: 'open', title: 'Вторая' }, t(9));
rows = applyMark(rows, { board: 'big', taskId: 1, op: 'open', title: null }, t(10));
assert.deepEqual(rows.map(r => r.taskId), [1, 2]);
assert.equal(rows[0].title, 'Первая', 'пустой заголовок не затирает сохранённый');
rows = applyMark(rows, { board: 'big', taskId: 2, op: 'fav', title: null }, t(11));
rows = applyMark(rows, { board: 'big', taskId: 2, op: 'fav', title: null }, t(12));
assert.equal(rows.find(r => r.taskId === 2)?.favoriteAt, t(11), 'повторная звёздочка не меняет дату');
rows = applyMark(rows, { board: 'big', taskId: 3, op: 'fav', title: 'Только избранное' }, t(13));
let v = splitMarks(rows);
assert.deepEqual(v.favorites.map(r => r.taskId), [3, 2], 'избранное — новые сверху');
assert.deepEqual(v.recent.map(r => r.taskId), [1], 'в «Недавних» без избранного');
rows = applyMark(rows, { board: 'big', taskId: 3, op: 'unfav' }, t(14));
assert.equal(rows.some(r => r.taskId === 3), false, 'убрали из избранного, а не открывали — записи нет');
rows = applyMark(rows, { board: 'big', taskId: 2, op: 'unfav' }, t(14));
v = splitMarks(rows);
assert.deepEqual(v.recent.map(r => r.taskId), [1, 2], 'открытая и снятая со звезды — вернулась в недавние по времени открытия');
// Недавние — не больше 15 в ответе.
let many: TaskMark[] = [];
for (let i = 1; i <= 30; i++) many = applyMark(many, { board: 'repeat', taskId: i, op: 'open' }, new Date(Date.UTC(2026, 11, 16, 0, i)).toISOString());
assert.equal(splitMarks(many).recent.length, 15);
assert.equal(splitMarks(many).recent[0].taskId, 30);

// Подписи времени по Москве.
const now = new Date('2026-12-16T12:00:00Z'); // 15:00 МСК
assert.equal(whenLabel('2026-12-16T09:40:00Z', now), '12:40');
assert.equal(whenLabel('2026-12-15T15:05:00Z', now), 'вчера, 18:05');
assert.equal(whenLabel('2026-12-14T10:00:00Z', now), '14.12');
assert.equal(whenLabel('2025-12-14T10:00:00Z', now), '14.12.2025');
assert.equal(whenLabel('2026-12-15T21:30:00Z', now), '00:30', 'после полуночи по Москве — уже сегодня');
assert.equal(whenLabel(null, now), '');
console.log('assert-kanban-marks: OK');

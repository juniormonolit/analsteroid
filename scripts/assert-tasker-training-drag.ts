// Перенос занятия перетаскиванием (17.12): кого можно тащить и куда можно бросить. npm run test:tasker (без БД).
import assert from 'node:assert/strict';
import { canDragEvent, dropVerdict, movedEnough, type DragEventLike } from '../features/tasker/trainings/dragRules';

const now = Date.parse('2026-12-17T07:00:00Z'); // чт 17.12, 10:00 МСК
const ev: DragEventLike = { id: 7, title: 'Звонок после счёта', startsAt: '2026-12-17T08:15:00Z', durationMin: 60, canEdit: true, cancelledAt: null };

// Кого можно тащить
assert.equal(canDragEvent(ev, now), true);
assert.equal(canDragEvent({ ...ev, canEdit: false }, now), false, 'без права «Изменить» — нет');
assert.equal(canDragEvent({ ...ev, heldAt: '2026-12-17T09:00:00Z' }, now), false, 'проведённое — нет');
assert.equal(canDragEvent({ ...ev, cancelledAt: '2026-12-16T09:00:00Z' }, now), false, 'отменённое — нет');
assert.equal(canDragEvent({ ...ev, startsAt: '2026-12-17T06:00:00Z' }, now), false, 'прошедшее (началось) — нет');
assert.equal(canDragEvent({ ...ev, mergedInto: 9 }, now), false, 'объединённое — нет');

// Порог: дрожание руки при клике — не перетаскивание
assert.equal(movedEnough(3, 3), false);
assert.equal(movedEnough(4, 3), true);

const base = { event: ev, slot: { durationMin: 60 }, occupants: [], closed: null, nowMs: now };
// Свободный будущий слот — можно, время и длительность — слота
assert.deepEqual(dropVerdict({ ...base, day: '2026-12-18', time: '09:30', slot: { durationMin: 45 } }),
  { ok: true, startsAt: '2026-12-18T06:30:00.000Z', durationMin: 45 });
// Нет слота
assert.equal(dropVerdict({ ...base, day: '2026-12-18', time: '09:30', slot: null }).ok, false);
// Та же ячейка — не перенос
const same = dropVerdict({ ...base, day: '2026-12-17', time: '11:15' });
assert.equal(same.ok, false); assert.equal(!same.ok && same.same, true);
// Прошедший слот
assert.equal(dropVerdict({ ...base, day: '2026-12-16', time: '11:15' }).ok, false);
// Занят другим занятием — причина с темой
const busy = dropVerdict({ ...base, day: '2026-12-18', time: '11:15', occupants: [{ id: 8, title: 'Возражения' }] });
assert.deepEqual(busy, { ok: false, reason: 'Слот занят: «Возражения»' });
// Само занятие в ячейке не мешает (теоретически — другая неделя с тем же id не встречается, но правило честное)
assert.equal(dropVerdict({ ...base, day: '2026-12-18', time: '11:15', occupants: [{ id: 7, title: ev.title }] }).ok, true);
// Закрыто тренером
assert.deepEqual(dropVerdict({ ...base, day: '2026-12-18', time: '11:15', closed: 'отпуск' }), { ok: false, reason: 'Время закрыто: отпуск' });
assert.deepEqual(dropVerdict({ ...base, day: '2026-12-18', time: '11:15', closed: '' }), { ok: false, reason: 'Время закрыто тренером' });

console.log('assert-tasker-training-drag: OK');

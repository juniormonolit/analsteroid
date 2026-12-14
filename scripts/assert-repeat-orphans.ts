// «Ничьи задачи» повторки: кто «не работает» и раскладка «поровну» (features/repeat-kanban/engine/orphansShared.ts).
import assert from 'node:assert/strict';
import { isGone, orphanReason, spreadEvenly } from '../features/repeat-kanban/engine/orphansShared';

// Кто не работает (правило по данным прода 14.12: оргструктура не в счёт).
const base = { emp: true, runDone: false, leaving: false, bitrixActive: true as boolean | undefined };
assert.equal(orphanReason(base), null, 'работает');
assert.equal(orphanReason({ ...base, bitrixActive: false }), 'bitrix_off', 'отключён в Битриксе — главнее всего');
assert.equal(orphanReason({ ...base, runDone: true, leaving: true }), 'dismissed', 'прогон done — уволен, даже если были отменённые');
assert.equal(orphanReason({ ...base, emp: false }), 'emp_off', 'Бабак/Генкал: сотрудник неактивен');
assert.equal(orphanReason({ ...base, emp: null }), null, 'v2: нет в сотрудниках — не признак (11 живых менеджеров МСК)');
assert.equal(orphanReason({ ...base, emp: null, leaving: true }), 'leaving', 'Козлов 4407: нет в сотрудниках + черновик — уходит');
assert.equal(orphanReason({ ...base, emp: null, runDone: true }), 'dismissed', 'нет в сотрудниках + прогон done — уволен');
assert.equal(orphanReason({ ...base, leaving: true }), 'leaving', 'Морозко: отменённый прогон и объявление — уходит');
assert.equal(orphanReason({ ...base, bitrixActive: undefined }), null, 'Битрикс недоступен — судим по БД');
assert.equal(isGone('leaving'), false, 'уходит — не ушёл');
assert.equal(isGone('emp_off'), true);
assert.equal(isGone(null), false);

// Поровну.
const count = (r: { to: string }[]) => r.reduce<Record<string, number>>((m, x) => ({ ...m, [x.to]: (m[x.to] ?? 0) + 1 }), {});
assert.deepEqual(count(spreadEvenly([1, 2, 3, 4], ['a', 'b'], { a: 4, b: 2 })), { b: 2, a: 2 }, '4 на двоих — по 2');
assert.deepEqual(count(spreadEvenly([1, 2, 3, 4, 5], ['a', 'b'], { a: 4, b: 2 })), { b: 3, a: 2 }, 'остаток — менее загруженному');
assert.deepEqual(count(spreadEvenly([1, 2], ['a', 'b', 'c'], { a: 1, b: 0, c: 5 })), { b: 1, a: 1 }, 'задач меньше, чем людей — свободнее первые');
assert.deepEqual(spreadEvenly([1], []), [], 'некому — пусто');
console.log('repeat orphans: ok');

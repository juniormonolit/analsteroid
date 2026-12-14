// «Ничьи задачи» повторки: кто «не работает» и раскладка «поровну» (features/repeat-kanban/engine/orphansShared.ts).
import assert from 'node:assert/strict';
import { orphanReason, spreadEvenly } from '../features/repeat-kanban/engine/orphansShared';

// Кто не работает.
assert.equal(orphanReason({ orgActive: true, empActive: true, bitrixActive: true }), null, 'действующий');
assert.equal(orphanReason({ orgActive: true, empActive: true, bitrixActive: false }), 'bitrix_off', 'отключён в Битриксе — главнее оргструктуры');
assert.equal(orphanReason({ orgActive: false, empActive: true, bitrixActive: true }), 'org_off', 'неактивен в оргструктуре');
assert.equal(orphanReason({ orgActive: null, empActive: null, bitrixActive: true }), 'not_in_org', 'учётка без сотрудника');
assert.equal(orphanReason({ orgActive: null, empActive: true, bitrixActive: true }), null, 'не менеджер, но сотрудник (РОП, офис) — работает');
assert.equal(orphanReason({ orgActive: true, empActive: null, bitrixActive: undefined }), null, 'Битрикс недоступен — судим по БД');

// Поровну.
const count = (r: { to: string }[]) => r.reduce<Record<string, number>>((m, x) => ({ ...m, [x.to]: (m[x.to] ?? 0) + 1 }), {});
assert.deepEqual(count(spreadEvenly([1, 2, 3, 4], ['a', 'b'], { a: 4, b: 2 })), { b: 2, a: 2 }, '4 на двоих — по 2');
assert.deepEqual(count(spreadEvenly([1, 2, 3, 4, 5], ['a', 'b'], { a: 4, b: 2 })), { b: 3, a: 2 }, 'остаток — менее загруженному');
assert.deepEqual(count(spreadEvenly([1, 2], ['a', 'b', 'c'], { a: 1, b: 0, c: 5 })), { b: 1, a: 1 }, 'задач меньше, чем людей — свободнее первые');
assert.deepEqual(spreadEvenly([1], []), [], 'некому — пусто');
console.log('repeat orphans: ok');

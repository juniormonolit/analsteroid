// «Ничьи задачи» повторки: кто «не работает» и раскладка «поровну» (features/repeat-kanban/engine/orphansShared.ts).
import assert from 'node:assert/strict';
import { isGone, isHumanName, isOrphanCard, orphanReason, reoccupied, spreadEvenly } from '../features/repeat-kanban/engine/orphansShared';

// Кто не работает. Решают только живой Битрикс и Увольнятор: оргструктура и sa.employees — не признак
// (прод 14.12: по оргструктуре ничьих 0; «нет в сотрудниках» — 11 живых МСК; Генкал 1910 / Бабак 1850 — is_active=false,
// а в Битриксе активны — ложное срабатывание у РОПа).
const base = { runDone: false, leaving: false, bitrixActive: true as boolean | undefined };
assert.equal(orphanReason(base), null, 'работает');
assert.equal(orphanReason({ ...base, bitrixActive: false }), 'bitrix_off', 'отключён в Битриксе — главнее всего');
assert.equal(orphanReason({ ...base, runDone: true, leaving: true }), 'dismissed', 'прогон done — уволен, даже если были отменённые');
assert.equal(orphanReason({ ...base, leaving: true }), 'leaving', 'Морозко / Козлов 4407: отменённый или черновой прогон — уходит');
assert.equal(orphanReason({ ...base, bitrixActive: undefined }), null, 'Битрикс недоступен — без Увольнятора не судим');
assert.equal(orphanReason({ ...base, bitrixActive: undefined, runDone: true }), 'dismissed', 'Битрикс недоступен, прогон done — уволен');
assert.equal(isGone('leaving'), false, 'уходит — не ушёл: на доску «Ничьих» сам не попадает');
assert.equal(isGone('bitrix_off'), true);
assert.equal(isGone('dismissed'), true);
assert.equal(isGone(null), false);
assert.equal(isGone(undefined), false);

// Поровну.
const count = (r: { to: string }[]) => r.reduce<Record<string, number>>((m, x) => ({ ...m, [x.to]: (m[x.to] ?? 0) + 1 }), {});
assert.deepEqual(count(spreadEvenly([1, 2, 3, 4], ['a', 'b'], { a: 4, b: 2 })), { b: 2, a: 2 }, '4 на двоих — по 2');
assert.deepEqual(count(spreadEvenly([1, 2, 3, 4, 5], ['a', 'b'], { a: 4, b: 2 })), { b: 3, a: 2 }, 'остаток — менее загруженному');
assert.deepEqual(count(spreadEvenly([1, 2], ['a', 'b', 'c'], { a: 1, b: 0, c: 5 })), { b: 1, a: 1 }, 'задач меньше, чем людей — свободнее первые');
assert.deepEqual(spreadEvenly([1], []), [], 'некому — пусто');

// Доска «Ничьих» 23.12: 1972 и 1866 уволены, 2038 (Меморская) и 2040 (Степаньян) работают.
const gone = (id: string) => ['1972', '1866', '1913'].includes(id);
const card = (managerId: string, currentManagerId: string | null, openTaskOwnerId: string | null) => ({ managerId, currentManagerId, openTaskOwnerId });
assert.equal(isOrphanCard(card('1972', null, '2038'), gone), false, 'задача уже у Меморской — не ничья');
assert.equal(isOrphanCard(card('1866', '2040', '2040'), gone), false, 'Степаньян: продавец заморожен, задача у неё — не ничья');
assert.equal(isOrphanCard(card('1866', '2040', null), gone), false, 'задачи нет, сделку ведёт работающий — не ничья');
assert.equal(isOrphanCard(card('1866', null, null), gone), true, 'заказчик ушедшего без задачи — остаётся');
assert.equal(isOrphanCard(card('2040', null, '1913'), gone), true, 'заказчик работающего, а задача на ушедшей — ничья');

// Аккаунт отдали новому человеку — снова работает.
const fin = '2026-12-03T14:06:34Z';
assert.equal(isHumanName('Manager116'), false); assert.equal(isHumanName('User 17717'), false); assert.equal(isHumanName('Анна Ефимова'), true);
assert.equal(reoccupied(fin, [{ name: 'Анна Ефимова', from: '2026-09-16T00:00:00Z' }]), false, 'имя прежнее — уволена');
assert.equal(reoccupied(fin, [{ name: 'Manager116', from: '2026-12-05T00:00:00Z' }]), false, 'слот освободили — никого');
assert.equal(reoccupied(fin, [{ name: 'Manager116', from: '2026-12-05T00:00:00Z' }, { name: 'Иван Петров', from: '2026-12-20T00:00:00Z' }]), true, 'новый человек');
console.log('repeat orphans: ok');

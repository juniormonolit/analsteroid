/**
 * Assert-скрипт: окно задачи после закрывающего действия (16.12, БЧ 168924) — чистые функции, без сети.
 *  1. pickOpen: «закрыл → окно показывает завершённую», даже если доска карточку больше не показывает.
 *  2. staleActionNotice: «Принять» по уже закрытой задаче — не ошибка, а нейтральный текст и свежая карточка.
 *  3. displayName: слот «manager2919» → имя из оргструктуры.
 *
 * Запуск: npm run test:big-window
 */
import { pickOpen } from '../components/kanban/pickOpen.ts';
import { staleActionNotice } from '../features/big-deals-kanban/engine/staleAction.ts';
import { displayName, isSlotName } from '../features/big-deals-kanban/engine/slotName.ts';

let failures = 0, passed = 0;
function check(cond: boolean, label: string, extra?: unknown) {
  if (cond) { passed++; console.log(`  ok   ${label}`); } else { failures++; console.error(`  FAIL ${label}`, extra ?? ''); }
}

console.log('1. окно после действия');
type C = { id: number; state: string };
const control: C = { id: 168924, state: 'control' };
const done: C = { id: 168924, state: 'done' };
const board = new Map<number, C>([[168924, control]]);
const find = (id: number) => board.get(id) ?? null;
check(pickOpen(168924, find, control, null)?.state === 'control', 'до действия — карточка доски');
board.delete(168924); // закрытая задача ушла с доски
check(pickOpen(168924, find, control, null)?.state === 'control', 'без ответа действия окно держало бы старый снимок (баг 16.12)');
check(pickOpen(168924, find, done, done)?.state === 'done', 'ответ действия (state done) — окно показывает «завершена»');
board.set(168924, done);
check(pickOpen(168924, find, done, null)?.state === 'done', 'доска перечитана — снова доска');
check(pickOpen(1, find, done, done) === null && pickOpen(0, find, done, done) === null, 'чужой id / нет задачи — ничего');

console.log('2. действие по устаревшему окну');
check(!!staleActionNotice('approve', '5') && staleActionNotice('approve', '5')!.startsWith('Задача уже закрыта'), '«Принять» по закрытой — нейтрально');
for (const t of ['accept', 'return', 'complete', 'reassign', 'deadline']) check(staleActionNotice(t, '5') !== null, `${t} по закрытой — без ошибки`);
check(staleActionNotice('approve', '4') === null && staleActionNotice('approve', '3') === null, '«Принять» по открытой — выполняется');
check(staleActionNotice('return', '3') !== null && staleActionNotice('return', '4') === null, '«На доработку» — только из «ждёт контроля»');
check(staleActionNotice('renew', '3') !== null && staleActionNotice('renew', '5') === null, '«Возобновить» — только закрытую');
check(staleActionNotice('comment', '5') === null && staleActionNotice('move', '5') === null, 'чат и перенос колонки закрытой — как раньше');

console.log('3. имя слота');
check(isSlotName('manager2919') && !isSlotName('Иван Петров'), 'слот распознан');
check(displayName('manager2919', 'Анна Смирнова') === 'Анна Смирнова', 'слот → имя из оргструктуры');
check(displayName('manager2919', 'User 2919') === 'manager2919' && displayName('manager2919', null) === 'manager2919', 'в оргструктуре нет человеческого — что есть');
check(displayName('Иван Петров', 'Другое Имя') === 'Иван Петров', 'обычное имя Битрикса не трогаем');

console.log(`\n${passed} ok, ${failures} fail`);
if (failures) process.exit(1);

// Кто «текущий менеджер» в окнах повторки (24.12, Будковский: у задачи Луневой стояла «Алина Крайнова (без смены)»).
import assert from 'node:assert/strict';
import { dealManager, isReassign, taskManager } from '../features/repeat-kanban/cardManager';

const card = (o: object = {}) => ({ managerId: '1970', managerName: 'Продавец', currentManager: null, task: null, ...o });
const task = (responsibleId: string | null, responsibleName: string | null) => ({ responsibleId, responsibleName });

assert.deepEqual(taskManager(card({ task: task('1953', 'Исполнитель') })), { id: '1953', name: 'Исполнитель' }, 'исполнитель задачи, а не продавец');
assert.deepEqual(taskManager(card({ currentManager: { id: '7', name: 'Ведёт' }, task: task('1953', 'Исполнитель') })).id, '1953');
assert.deepEqual(taskManager(card({ currentManager: { id: '7', name: 'Ведёт' }, task: task('7', null) })), { id: '7', name: 'Ведёт' });
assert.deepEqual(taskManager(card({ task: task('1970', null) })), { id: '1970', name: 'Продавец' });
assert.deepEqual(taskManager(card({ task: task(null, null) })), { id: '1970', name: 'Продавец' });
assert.deepEqual(taskManager(card()), { id: '1970', name: 'Продавец' });
assert.equal(dealManager(card({ currentManager: { id: '7', name: 'Ведёт' } })).id, '7');

assert.equal(isReassign('1953', '1953'), false, 'выбрали того же исполнителя — обычный возврат, задача не пересоздаётся');
assert.equal(isReassign('1970', '1953'), true, 'продавец — это смена');
assert.equal(isReassign('1953', null), true, 'задачу удалили');
for (const x of [undefined, '', 'x', 5]) assert.equal(isReassign(x, '1953'), false);
console.log('repeat card manager: ok');

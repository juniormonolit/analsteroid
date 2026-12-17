// Задачи по сделке в окне БЧ (15.12, задача 173723): индекс доски + живой список окна, старые задачи не теряются.
// npm run test:big-related
import assert from 'node:assert/strict';
import { dealsOfTask, mergeRelated } from '../features/big-deals-kanban/engine/related';
import { relatedOfDeal, type BxRelRow } from '../features/big-deals-kanban/engine/enrich';
import type { BigRelatedTask } from '../features/big-deals-kanban/engine/types';

const rel = (id: number, changedAt: string | null, o: Partial<BigRelatedTask> = {}): BigRelatedTask => ({
  id, title: `Задача ${id}`, groupName: null, state: 'in_progress', responsible: null, changedAt, url: `u/${id}`, ...o,
});

// Индекс доски (14 дней) — только свежая; живой список — все задачи сделки, в т.ч. закрытые месяц назад.
const index = [rel(175000, '2026-12-14T10:00:00Z')];
const live = [
  rel(175000, '2026-12-15T09:00:00Z', { state: 'done' }),       // та же задача, свежее состояние
  rel(173692, '2026-11-09T12:00:00Z', { state: 'done' }),       // группа 13, завершена 09.11 — как у Осипова
  rel(174414, '2026-11-03T12:00:00Z', { state: 'done' }),       // группа 101, завершена 03.11
  rel(170001, null),
];
assert.deepEqual(mergeRelated(index).map(r => r.id), [175000], 'до ответа окна — то, что есть с доски');
assert.deepEqual(mergeRelated(index, null).map(r => r.id), [175000]);
const m = mergeRelated(index, live);
assert.deepEqual(m.map(r => r.id), [175000, 173692, 174414, 170001], 'без повторов, свежие сверху, без даты — в конце');
assert.equal(m[0].state, 'done', 'живое состояние перекрывает индекс');
assert.equal(m[0].changedAt, '2026-12-15T09:00:00Z');
assert.deepEqual(mergeRelated([], live).length, 4, 'индекс пуст (ещё не собран) — всё из живого списка');
assert.deepEqual(mergeRelated([rel(1, null), rel(2, null)]).map(r => r.id), [2, 1], 'без дат — новые id выше');
// Ответ Битрикса → список: задачи проектов БЧ не берём, только эту сделку, закрытые — тоже.
const rows: BxRelRow[] = [
  { id: '173692', title: 'Логистика', status: '5', groupId: '13', group: { name: 'Логисты' }, responsibleId: '10', changedDate: '2026-11-09T12:00:00+03:00', ufCrmTask: ['D_276388'] },
  { id: '174414', title: 'Снабжение', status: '5', groupId: '101', responsibleId: '11', changedDate: '2026-11-03T12:00:00+03:00', ufCrmTask: ['D_276388', 'C_5'] },
  { id: '173723', title: 'Сама задача БЧ', status: '2', groupId: '74', responsibleId: '12', changedDate: '2026-12-15T10:00:00+03:00', ufCrmTask: ['D_276388'] },
];
const got = relatedOfDeal(276388, rows);
assert.deepEqual(got.map(r => r.id).sort(), [173692, 174414]);
assert.equal(got.find(r => r.id === 173692)?.groupName, 'Логисты');
assert.equal(got.find(r => r.id === 174414)?.state, 'done');
// Окно задачи Задачника (17.12): задача БЧ по сделке — тоже вкладка (keepBig), чужая сделка — нет.
const all = relatedOfDeal(276388, [...rows, { id: '1', title: 'Другая сделка', status: '2', groupId: '13', responsibleId: '10', ufCrmTask: ['D_1'] }], { keepBig: true });
assert.deepEqual(all.map(r => r.id).sort(), [173692, 173723, 174414], 'keepBig — задача БЧ в списке');
assert.deepEqual([...dealsOfTask({ ufCrmTask: ['D_276388', 'C_5', 'D_x', 'D_12'] })], [276388, 12], 'сделки задачи — только D_<число>');
assert.equal(dealsOfTask({ ufCrmTask: null }).size, 0);

// Чип колонки (16.12): только колонки проекта задачи. Набор «МСК Большие сделки ОС» (81) — как в Битриксе 16.12.
import('../features/big-deals-kanban/engine/columns').then(({ columnsForGroup }) => {
  const g81 = ['new', 'assigned', 'check', 'reserve', 'sold', 'lost_check', 'lost_done'] as const;
  const { shown, missing } = columnsForGroup(g81, 'new');
  assert.deepEqual(shown.map(c => c.key), [...g81]);
  assert.ok(missing.some(c => c.key === 'reserve_confirmed') && missing.some(c => c.key === 'logist') && missing.some(c => c.key === 'invoice'));
  assert.ok(columnsForGroup(g81, 'hold').shown.some(c => c.key === 'hold'), 'текущая колонка видна, даже если её стадии нет');
  assert.equal(columnsForGroup(null, 'new').shown.length, 13, 'доска не пришла — все колонки');
  assert.equal(columnsForGroup(null, 'new').missing.length, 0);
  console.log('assert-big-related: OK');
});

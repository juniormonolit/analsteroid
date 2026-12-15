// Проверка: соисполнители и наблюдатели задач повторки из живого Битрикса и фильтр «Мои задачи» (жалоба Руденко 15.12).
// npm run test:repeat-live-participants
import assert from 'node:assert/strict';
import { __test, absorbPage, liveParticipants, loadLiveParticipants, pageCommand } from '../features/repeat-kanban/engine/liveParticipants';
import { idsOf, isMineTask } from '../features/repeat-kanban/engine/tasks';

// Команда страницы: проект, без завершённых, только нужные поля.
const cmd = decodeURIComponent(pageCommand(100, 118));
assert.ok(cmd.startsWith('tasks.task.list?'), cmd);
for (const part of ['filter[GROUP_ID]=118', 'filter[!STATUS]=5', 'select[0]=ID', 'select[1]=ACCOMPLICES', 'select[2]=AUDITORS', 'start=100'])
  assert.ok(cmd.includes(part), `${part} в ${cmd}`);

// Разбор страницы: соисполнители + наблюдатели, без нулей и повторов.
const m = new Map<number, string[]>();
assert.equal(absorbPage({ tasks: [{ id: '176420', accomplices: ['1990'], auditors: ['1898', '1990'] }, { id: '5', accomplices: [], auditors: ['0'] }] }, m), 2);
assert.deepEqual(m.get(176420), ['1990', '1898']);
assert.deepEqual(m.get(5), []);
assert.equal(absorbPage(null, m), 0);

// Постраничный batch: 25 страниц на вызов, остановка на неполной странице.
const fakeTasks = Array.from({ length: 1260 }, (_, i) => ({ id: String(i + 1), accomplices: i === 1234 ? ['1990'] : [], auditors: [] }));
let calls = 0;
const fake = async (c: Record<string, string>) => {
  calls++;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(c)) {
    const start = Number(new URLSearchParams(v.split('?')[1]).get('start'));
    out[k] = { tasks: fakeTasks.slice(start, start + 50) };
  }
  return out;
};
const all = await loadLiveParticipants(fake);
assert.equal(all.size, 1260, 'все открытые задачи');
assert.equal(calls, 2, '1260 задач = 26 страниц = 2 batch');
assert.deepEqual(all.get(1235), ['1990']);

// Слияние: копия (пусто у задач из Roan) + журнал + живой Битрикс.
assert.deepEqual(idsOf([], [], undefined, all.get(1235)), ['1990']);
assert.deepEqual(idsOf('{1990}', null, ['77'], ['1990', '1898']).sort(), ['1898', '1990', '77']);
assert.deepEqual(idsOf(undefined, undefined, undefined, undefined), []);

// «Мои задачи»: постановщик, соисполнитель, наблюдатель — да; исполнитель-чужой — нет.
const task176420 = { createdById: '2054', participants: idsOf([], [], undefined, ['1990', '1898']) };
assert.ok(isMineTask(task176420, '1990'), 'Руденко — соисполнитель');
assert.ok(isMineTask(task176420, '1898'), 'наблюдатель');
assert.ok(isMineTask(task176420, '2054'), 'постановщик');
assert.ok(!isMineTask(task176420, '2040'), 'исполнитель сам по себе не «мой» (как и раньше)');
assert.ok(!isMineTask(null, '1990'), 'карточка без задачи');
// До живого снимка (копия пустая) — задача не видна: так было до правки.
assert.ok(!isMineTask({ createdById: '2054', participants: idsOf([], []) }, '1990'));

// Кэш: без вебхука фон не запускается, снимка нет; после сборки — отдаётся без ожидания.
__test.reset();
const saved = process.env.BITRIX_WEBHOOK_URL;
delete process.env.BITRIX_WEBHOOK_URL;
assert.equal(liveParticipants(), null);
await __test.refresh(fake);
assert.equal(liveParticipants()?.get(1235)?.[0], '1990');
// Ошибка Битрикса — старый снимок остаётся.
await __test.refresh(async () => { throw new Error('boom'); });
assert.equal(liveParticipants()?.size, 1260);
if (saved !== undefined) process.env.BITRIX_WEBHOOK_URL = saved;
__test.reset();

console.log('OK: repeat live participants');

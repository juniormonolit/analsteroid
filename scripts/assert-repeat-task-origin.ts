// Проверка: откуда задачи повторки («вручную / автоматически», собрание 14.12) и «прошлый рабочий день» аналитики.
// npm run test:repeat-task-origin
import assert from 'node:assert/strict';
import { classifyOrigins, isAutoOrigin, journalOrigin } from '../features/repeat-kanban/engine/taskOrigin';
import { dayLabel, prevWorkingDate } from '../features/rop-kanban/engine/staleRules';

// Журнал: via → источник.
assert.equal(journalOrigin(undefined, 'user'), 'kanban', 'кнопка в канбане');
assert.equal(journalOrigin('queue', 'user'), 'queue', 'выдана из очереди РОПа');
assert.equal(journalOrigin('auto', 'system'), 'auto', 'автопостановка');
assert.equal(journalOrigin(null, 'system'), 'auto', 'системный актор — автопостановка');

// Пачки робота среди задач «прямо в Битриксе».
const t0 = Date.parse('2026-12-11T09:01:00+03:00');
const tasks = [
  { id: 1, createdBy: '500', createdAt: t0 },          // пачка робота: 1–3 с разрывом ≤ 20 с
  { id: 2, createdBy: '500', createdAt: t0 + 5_000 },
  { id: 3, createdBy: '500', createdAt: t0 + 20_000 },
  { id: 4, createdBy: '500', createdAt: t0 + 600_000 }, // тот же постановщик через 10 минут — руками
  { id: 5, createdBy: '600', createdAt: t0 },          // другой постановщик, одиночная — руками
  { id: 6, createdBy: '600', createdAt: t0 + 1_000 },  // вторая — две подряд ещё не пачка
  { id: 7, createdBy: '500', createdAt: t0 + 2_000 },  // в журнале канбана — из канбана, даже внутри пачки
  { id: 8, createdBy: null, createdAt: t0 },
];
const o = classifyOrigins(tasks, new Map([[7, 'kanban' as const]]));
assert.deepEqual([1, 2, 3].map(id => o.get(id)), ['robot', 'robot', 'robot'], 'три за секунды — робот');
assert.equal(o.get(4), 'bitrix', 'одиночная через 10 минут — руками в Битриксе');
assert.equal(o.get(5), 'bitrix');
assert.equal(o.get(6), 'bitrix', 'две подряд — не пачка (ROBOT_MIN = 3)');
assert.equal(o.get(7), 'kanban', 'журнал главнее пачки');
assert.equal(o.get(8), 'bitrix', 'без постановщика — руками');
assert.equal(isAutoOrigin('robot'), true);
assert.equal(isAutoOrigin('auto'), true);
assert.equal(isAutoOrigin('queue'), false, 'очередь — решение РОПа, вручную');
assert.equal(isAutoOrigin('bitrix'), false);

// Прошлый рабочий день: понедельник 14.12 → пятница 11.12 (собрание 14.12), вторник → понедельник.
assert.equal(prevWorkingDate('2026-12-14'), '2026-12-11');
assert.equal(dayLabel('2026-12-11'), 'пт, 11.12');
assert.equal(prevWorkingDate('2026-12-15'), '2026-12-14');
assert.equal(dayLabel('2026-12-14'), 'пн, 14.12');

console.log('repeat task origin: ok');

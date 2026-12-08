// Окно задачи: «← Предыдущая» и «Недавние задачи» (ТЗ 08.12 «единый канбан», этап 5) — чистая логика components/task-window/recent.ts.
// npm run test:task-recent
import assert from 'node:assert/strict';
import { RECENT_LIMIT, previousOf, pushRecent, stepTrail, taskHref, type RecentTask, type TaskRef } from '../components/task-window/recent';

const A: TaskRef = { section: 'big', id: 1, title: 'Кабель' };
const B: TaskRef = { section: 'repeat', id: 1, title: 'ООО Ромашка' }; // тот же id, другой раздел — другая задача
const C: TaskRef = { section: 'tasker', id: 7, title: 'Сделка 5 · Иванов' };

// След: A → B → C, ← идёт назад по цепочке (C→B→A), а не качается между двумя.
let tr: TaskRef[] = [];
for (const t of [A, B, C]) tr = stepTrail(tr, t);
assert.deepEqual(previousOf(C, tr), B);
tr = stepTrail(tr, B, true);              // нажали ← (или браузерное «Назад»)
assert.deepEqual(tr, [A, B]);
assert.deepEqual(previousOf(B, tr), A);
tr = stepTrail(tr, A, true);
assert.equal(previousOf(A, tr), null);
// закрыл B, открыл A с доски — шаг вперёд: ← ведёт на B
assert.deepEqual(previousOf(A, stepTrail([A, B], A)), B);
// повторная запись той же (пришёл логин, обновился заголовок) — без дубля
tr = stepTrail(tr, { ...A, title: 'Кабель ВВГ' });
assert.equal(tr.length, 1);
assert.equal(tr[0].title, 'Кабель ВВГ');
// открытая задача — не верх следа (рассинхрон) — кнопки нет
assert.equal(previousOf(C, [A, B]), null);

// Недавние: новая сверху, без дублей, не больше 10.
let rec: RecentTask[] = [];
rec = pushRecent(rec, A, 1);
rec = pushRecent(rec, B, 2);
rec = pushRecent(rec, A, 3);
assert.deepEqual(rec.map(r => `${r.section}:${r.id}@${r.at}`), ['big:1@3', 'repeat:1@2']);
for (let i = 0; i < 15; i++) rec = pushRecent(rec, { section: 'tasker', id: 100 + i, title: `t${i}` }, 10 + i);
assert.equal(rec.length, RECENT_LIMIT);
assert.equal(rec[0].id, 114);
assert.ok(pushRecent([], { ...A, title: 'x'.repeat(500) }, 1)[0].title.length <= 120);

// Адрес: тот же раздел — фильтры доски сохраняются; другой — его страница (+ mock в демо); вход из Битрикса — свой путь.
assert.equal(taskHref({ section: 'big', id: 5 }, { pathname: '/big-deals-kanban', search: '?task=4&mgr=12' }), '/big-deals-kanban?task=5&mgr=12');
assert.equal(taskHref({ section: 'tasker', id: 9 }, { pathname: '/big-deals-kanban', search: '?task=4&mgr=12&mock=1' }), '/tasker?task=9&mock=1');
assert.equal(taskHref({ section: 'repeat', id: 3 }, { pathname: '/tasker', search: '' }), '/repeat-kanban?task=3');
assert.equal(taskHref({ section: 'big', id: 5 }, { pathname: '/bx/big-deals-kanban', search: '?mock=1' }), '/bx/big-deals-kanban?mock=1&task=5');

console.log('task-recent: ok');

// «Мои задачи» (MY_TASKS_SPEC.md): секции «Фокуса», ранжирование, светофор «Отдела», видимость, ядро синхронизации.
// npm run test:my-tasks
import assert from 'node:assert/strict';
import {
  BACKLOG_DAYS, TODAY_VISIBLE, buildFocus, canViewPerson, canViewTask, deptCounts, hasDeptView, lightOf, mskDayEnd,
  overdueDays, rankCompare, sectionOf,
} from '../features/my-tasks/engine/focus';
import {
  bxDate, dealOf, deadlineMoved, detectMoves, idsParams, missingInRange, myTasksSyncEnabled, parsePage, parseTask, planSweep,
  rangeBatch, rangeCommand, splitBatch, type MyTaskEvent, type SweepState,
} from '../features/my-tasks/engine/syncCore';
import { backoffMs, isQueryLimit } from '../lib/bitrix/restLimiter';
import { boardItem, buildBoard, dayLoad, dayTasks, doneTiles, meetingMinutes, mskDayStart, mskWeekStart, relDeadline } from '../features/my-tasks/engine/board';
import type { MyTask } from '../features/my-tasks/engine/types';
import type { SessionScope } from '../lib/org/sessionScope';

const DAY = 86_400_000;
// 21.12.2026 12:00 МСК = 09:00 UTC
const NOW = Date.parse('2026-12-21T09:00:00Z');
const ME = '100';
let seq = 1;
const task = (p: Partial<MyTask>): MyTask => ({
  id: seq++, title: 't', status: 3, groupId: null, groupName: null, responsibleId: ME, responsibleName: null,
  creatorId: '200', creatorName: null, accomplices: [], auditors: [], deadline: null, createdAt: null,
  changedAt: new Date(NOW).toISOString(), closedAt: null, priority: 1, dealId: null, dealAmount: null,
  deadlineMoves: 0, deadlineMovesByExecutor: 0, ...p,
});
const at = (ms: number) => new Date(ms).toISOString();

// ── Конец дня по МСК ──
assert.equal(new Date(mskDayEnd(NOW)).toISOString(), '2026-12-21T21:00:00.000Z');
assert.equal(new Date(mskDayEnd(Date.parse('2026-12-21T22:30:00Z'))).toISOString(), '2026-12-22T21:00:00.000Z', 'после 00:00 МСК — уже завтра');

// ── Просрочка ──
assert.equal(overdueDays(task({ deadline: at(NOW - 60_000) }), NOW), 1, 'минута просрочки — 1 день');
assert.equal(overdueDays(task({ deadline: at(NOW - 3 * DAY) }), NOW), 3);
assert.equal(overdueDays(task({ deadline: at(NOW + DAY) }), NOW), 0);
assert.equal(overdueDays(task({}), NOW), 0);

// ── Секции ──
const sec = (t: MyTask, me = ME) => sectionOf(t, me, NOW)?.key ?? null;
assert.equal(sec(task({ deadline: at(NOW - 2 * DAY) })), 'burning');
assert.equal(sec(task({ deadline: at(NOW - (BACKLOG_DAYS + 1) * DAY) })), 'backlog', 'больше 30 дней — завалы (амнистия)');
assert.equal(sec(task({ deadline: at(NOW - BACKLOG_DAYS * DAY + 3600_000) })), 'burning', 'ровно 30 дней — ещё горит');
assert.equal(sec(task({ deadline: at(NOW + 3 * 3600_000) })), 'today', 'срок сегодня в 15:00 МСК');
assert.equal(sec(task({ deadline: at(Date.parse('2026-12-21T20:59:00Z')) })), 'today', '23:59 МСК — ещё сегодня');
assert.equal(sec(task({ deadline: at(Date.parse('2026-12-21T21:01:00Z')) })), 'later', '00:01 МСК — завтра');
assert.equal(sec(task({ status: 1, deadline: at(NOW + 5 * DAY) })), 'waiting', 'новая, не принятая — ждёт меня');
assert.equal(sectionOf(task({ status: 1, deadline: at(NOW + 5 * DAY) }), ME, NOW)?.item.action, 'Принять');
assert.equal(sec(task({ status: 1, deadline: at(NOW - DAY) })), 'burning', 'просроченная новая — горит');
assert.equal(sec(task({ responsibleId: '300', creatorId: ME, status: 4 })), 'waiting', 'сдали мне на приёмку');
assert.equal(sectionOf(task({ responsibleId: '300', creatorId: ME, status: 4 }), ME, NOW)?.item.action, 'Принять работу');
assert.equal(sec(task({ responsibleId: '300', creatorId: ME, status: 3 })), 'delegated');
assert.equal(sec(task({ status: 4 })), null, 'я сдал — работа не на мне');
assert.equal(sec(task({ status: 6 })), 'later', 'отложенная — позже');
assert.equal(sec(task({ status: 5 })), null, 'закрытые — не в фокусе');
assert.equal(sec(task({ responsibleId: '300', auditors: [ME] })), null, 'наблюдатель — только во «Все»');
assert.equal(sec(task({ responsibleId: '300', accomplices: [ME], deadline: at(NOW - DAY) })), 'helping', 'соисполнитель — не горит, «Я помогаю» (правка 21.12)');
assert.equal(sec(task({ responsibleId: '300', creatorId: ME, status: 4, changedAt: at(NOW - 45 * DAY) })), 'backlog', 'приёмка старше 30 дней — завалы');
assert.equal(sec(task({ responsibleId: '300', creatorId: ME, status: 4, changedAt: at(NOW - 10 * DAY) })), 'waiting', 'свежая приёмка — ждут меня');
assert.equal(sec(task({ responsibleId: ME, creatorId: ME, deadline: at(NOW + 5 * DAY) })), 'later', 'сам себе поставил — моя работа, не «поставил другим»');
assert.equal(sec(task({})), 'later', 'без срока — позже');

// ── Ранжирование: просрочка → срок → важность → сумма сделки ──
{
  const a = task({ deadline: at(NOW - 5 * DAY) });
  const b = task({ deadline: at(NOW - DAY) });
  const c = task({ deadline: at(NOW + 2 * 3600_000), priority: 2 });
  const d = task({ deadline: at(NOW + 2 * 3600_000), priority: 1, dealAmount: 1_000_000 });
  const e = task({ deadline: at(NOW + 2 * 3600_000), priority: 1, dealAmount: 50_000 });
  const f = task({ deadline: null, priority: 2 });
  const sorted = [f, e, d, c, b, a].sort((x, y) => rankCompare(x, y, NOW)).map(t => t.id);
  assert.deepEqual(sorted, [a.id, b.id, c.id, d.id, e.id, f.id]);
}

// ── «Сегодня» ограничено 7, раскладка целиком ──
{
  const list = [
    ...Array.from({ length: 10 }, (_, i) => task({ deadline: at(NOW + (i + 1) * 60_000) })),
    task({ deadline: at(NOW - DAY) }),
    task({ responsibleId: '300', creatorId: ME, status: 3, changedAt: at(NOW - 5 * DAY) }),
    task({ responsibleId: '300', creatorId: ME, status: 3 }),
    task({ responsibleId: '301', creatorId: ME, status: 3, deadline: at(NOW - DAY) }),
  ];
  const s = buildFocus(list, ME, NOW);
  const by = Object.fromEntries(s.map(x => [x.key, x]));
  assert.deepEqual(s.map(x => x.key), ['burning', 'today', 'waiting', 'delegated', 'helping', 'later', 'backlog']);
  assert.equal(by.today.items.length, 10);
  assert.equal(by.today.visible, TODAY_VISIBLE);
  assert.equal(by.burning.items.length, 1);
  assert.equal(by.later.collapsed, true);
  assert.equal(by.backlog.collapsed, true);
  // «Я поставил»: просроченная у исполнителя → зависшая без движения → свежая
  const del = by.delegated.items.map(i => i.reason);
  assert.match(del[0], /просрочено/);
  assert.match(del[1], /без движения/);
  assert.equal(del[2], 'в работе у исполнителя');
}

// ── Светофор «Отдела» ──
assert.equal(lightOf({ burning: 0, oldestBurningDays: 0 }), 'green');
assert.equal(lightOf({ burning: 2, oldestBurningDays: 2 }), 'yellow');
assert.equal(lightOf({ burning: 1, oldestBurningDays: 3 }), 'red', 'просрочка 3 дня — тонет');
assert.equal(lightOf({ burning: 10, oldestBurningDays: 1 }), 'red', '10 горящих — тонет');
{
  const c = deptCounts([
    task({ deadline: at(NOW - 2 * DAY) }),
    task({ deadline: at(NOW - 40 * DAY) }),
    task({ deadline: at(NOW + DAY) }),
    task({ status: 4 }),
    task({ responsibleId: '300', creatorId: ME, status: 4 }),
    task({ responsibleId: '300', creatorId: ME, status: 4, changedAt: at(NOW - 60 * DAY) }),
    task({ responsibleId: '301', accomplices: [ME], deadline: at(NOW - 5 * DAY) }),
  ], ME, NOW);
  assert.deepEqual(c, { open: 3, burning: 1, backlog: 1, oldestBurningDays: 2, waitingControl: 1, toAccept: 1 });
  assert.equal(lightOf(c), 'yellow', 'завалы на цвет не влияют');
}

// ── Видимость (решение №9) ──
const all: SessionScope = { kind: 'all' };
const rop: SessionScope = { kind: 'depts', rootDeptIds: new Set(['d']), deptIds: new Set(['d']), managerIds: new Set(['10', '11', '12']) };
const mop: SessionScope = { kind: 'self', managerIds: new Set(['11']) };
assert.ok(canViewPerson(mop, '11', '11'), 'свой — всегда');
assert.ok(!canViewPerson(mop, '11', '12'), 'МОП чужого не видит');
assert.ok(canViewPerson(rop, '10', '12'), 'РОП видит подчинённого');
assert.ok(!canViewPerson(rop, '10', '99'), 'РОП не видит чужой отдел');
assert.ok(canViewPerson(all, '1', '99'));
const foreign = { responsibleId: '99', creatorId: '98', accomplices: [] as string[], auditors: [] as string[] };
assert.ok(!canViewTask(rop, '10', foreign), 'задача чужого отдела закрыта');
assert.ok(canViewTask(rop, '10', { ...foreign, auditors: ['12'] }), 'подчинённый — наблюдатель: руководитель видит ВСЕ задачи подчинённого');
assert.ok(canViewTask(mop, '11', { ...foreign, accomplices: ['11'] }), 'участник видит свою');
assert.ok(!canViewTask(mop, '11', foreign));
assert.ok(canViewTask(all, null, foreign));
assert.ok(!hasDeptView(mop, '11'), 'МОП без отдела — без вкладки «Отдел»');
assert.ok(hasDeptView({ kind: 'self', managerIds: new Set(['11', '13']) }, '11'), 'директор филиала с прямыми — с «Отделом»');
assert.ok(hasDeptView(rop, '10'));

// ── Ядро синка ──
{
  const t = parseTask({
    id: '176420', title: 'Перезвонить', status: '3', groupId: '118', group: { name: 'Повторные продажи' },
    responsibleId: '1990', responsible: { name: 'Руденко Иван' }, createdBy: '2098', creator: { name: 'Афанасьев' },
    accomplices: ['1898', '0', '1898'], auditors: { a: '2054' }, deadline: '2026-12-22T18:00:00+03:00',
    createdDate: '2026-12-01T10:00:00+03:00', changedDate: '2026-12-20T09:00:00+03:00', changedBy: '1990',
    closedDate: null, priority: '2', taskControl: 'Y', ufCrmTask: ['C_5', 'D_273512'],
  })!;
  assert.equal(t.taskId, 176420);
  assert.equal(t.groupName, 'Повторные продажи');
  assert.deepEqual(t.accomplices, [1898], 'нули и повторы выкинуты');
  assert.deepEqual(t.auditors, [2054], 'объект PHP вместо массива');
  assert.equal(t.deadlineAt, '2026-12-22T15:00:00.000Z');
  assert.equal(t.priority, 2);
  assert.equal(t.taskControl, true);
  assert.equal(t.dealId, 273512);
  assert.equal(parseTask({ id: '5', status: '9' }), null, 'неизвестный статус — мимо');
  assert.equal(parseTask(null), null);
  assert.equal(parsePage({ tasks: [{ id: 1, status: 2 }, { id: 'x' }] }).length, 1);
  assert.equal(dealOf(['C_1']), null);
}
{
  const cmd = decodeURIComponent(rangeCommand(1001));
  for (const part of ['filter[>=ID]=1001', 'filter[<ID]=1051', 'select[0]=ID', 'order[ID]=asc', 'start=0'])
    assert.ok(cmd.includes(part), `${part} в ${cmd}`);
  const b = rangeBatch(1, 3);
  assert.deepEqual(Object.keys(b), ['r1', 'r51', 'r101']);
  assert.equal(bxDate(Date.parse('2026-12-21T09:00:00Z')), '2026-12-21T12:00:00+03:00');
}
{
  assert.ok(!deadlineMoved(null, '2026-12-22T10:00:00Z'), 'первая постановка срока — не перенос');
  assert.ok(!deadlineMoved('2026-12-22T10:00:00Z', null), 'снятие срока — не перенос');
  assert.ok(!deadlineMoved('2026-12-22T10:00:00Z', '2026-12-22T10:00:30Z'), 'секунды — не перенос');
  assert.ok(deadlineMoved('2026-12-22T10:00:00Z', '2026-12-23T10:00:00Z'));
  const base = parseTask({ id: 7, status: 3, responsibleId: 50, changedBy: 50, deadline: '2026-12-23T10:00:00Z' })!;
  const prev = new Map([[7, { deadlineAt: '2026-12-22T10:00:00.000Z', deadlineMoves: 0, deadlineMovesByExecutor: 0 }]]);
  const mv = detectMoves([base], prev);
  assert.equal(mv.length, 1);
  assert.equal(mv[0].byExecutor, true, 'перенёс исполнитель');
  assert.equal(detectMoves([{ ...base, changedBy: 60 }], prev)[0].byExecutor, false, 'перенёс постановщик');
  assert.equal(detectMoves([base], new Map()).length, 0, 'новая задача — без переноса');
  assert.deepEqual(missingInRange([1, 2, 3, 60], new Set([2]), 1, 51), [1, 3], 'удалённые — только в своём диапазоне');
}

// ── Синк по событиям, управляемая сверка, лимитер ──────────────────────────────────────────────────────────────
{
  const p = idsParams(Array.from({ length: 70 }, (_, i) => i + 1)) as { filter: { ID: number[] } };
  assert.equal(p.filter.ID.length, 50, 'idsParams: не больше 50 id');
  assert.equal(Object.keys(rangeBatch(1, 25)).length, 25);

  const ev = (...e: MyTaskEvent[]) => new Set<MyTaskEvent>(e);
  const sb = splitBatch([[1, ev('ONTASKCOMMENTADD')], [2, ev('ONTASKUPDATE', 'ONTASKCOMMENTADD')], [3, ev('ONTASKDELETE')]]);
  assert.deepEqual(sb.commentOnly, [1], 'только комментарий — без REST');
  assert.deepEqual(sb.fetch, [2, 3]);
  assert.ok(sb.deleted.has(3) && !sb.deleted.has(2));

  assert.equal(myTasksSyncEnabled({ NODE_ENV: 'development' }), false, 'локально без RUN_JOBS_LOCALLY — выключен');
  assert.equal(myTasksSyncEnabled({ NODE_ENV: 'production' }), true);
  assert.equal(myTasksSyncEnabled({ NODE_ENV: 'production', DISABLE_BACKGROUND_JOBS: '1', BACKGROUND_JOBS_ALLOW: 'a, b' }), false);
  assert.equal(myTasksSyncEnabled({ NODE_ENV: 'production', DISABLE_BACKGROUND_JOBS: '1', BACKGROUND_JOBS_ALLOW: 'x, myTasksSync' }), true);

  const st = (p: Partial<SweepState>): SweepState => ({ mode: null, cursor: null, from: null, to: null, perTick: null, lastSweepAt: null, ...p });
  const MAX = 189_613;
  assert.equal(planSweep(st({}), NOW, MAX, false), null, 'нет ключа — сверки нет');
  assert.equal(planSweep(st({ mode: 'off', cursor: '5' }), NOW, MAX, false), null);
  const small = planSweep(st({ mode: 'run', from: '187000', to: '189600', perTick: '2' }), NOW, MAX, true)!;
  assert.deepEqual(small, { mode: 'run', from: 187000, to: 189600, batches: 2, fullPass: false }, 'run на диапазоне — и днём');
  assert.equal(planSweep(st({ mode: 'run', from: '187000', cursor: '188250' }), NOW, MAX, true)!.from, 188250, 'возобновление с курсора');
  assert.equal(planSweep(st({ mode: 'run', to: '999999' }), NOW, MAX, true)!.to, MAX, 'не дальше последнего id');
  assert.equal(planSweep(st({ mode: 'run' }), NOW, MAX, true)!.fullPass, true, 'весь портал → потом nightly');
  assert.equal(planSweep(st({ mode: 'nightly', lastSweepAt: new Date(NOW - 30 * 3600_000).toISOString() }), NOW, MAX, true), null, 'nightly днём не идёт');
  assert.equal(planSweep(st({ mode: 'nightly', lastSweepAt: new Date(NOW - 5 * 3600_000).toISOString() }), NOW, MAX, false), null, 'nightly не чаще 20 ч');
  const night = planSweep(st({ mode: 'nightly', lastSweepAt: new Date(NOW - 30 * 3600_000).toISOString() }), NOW, MAX, false)!;
  assert.equal(night.from, 1);
  assert.equal(planSweep(st({ mode: 'nightly', cursor: '50001', lastSweepAt: new Date(NOW - 3600_000).toISOString() }), NOW, MAX, false)!.from, 50001, 'начатую ночную — продолжить');

  assert.equal(backoffMs(1), 5_000);
  assert.equal(backoffMs(2), 10_000);
  assert.equal(backoffMs(20), 300_000, 'потолок 5 мин');
  assert.ok(isQueryLimit(new Error('Bitrix tasks.task.list: QUERY_LIMIT_EXCEEDED Too many requests')));
  assert.ok(isQueryLimit({ error: 'QUERY_LIMIT_EXCEEDED' }));
  assert.ok(!isQueryLimit(new Error('ACCESS_DENIED')));
}

// ── Доска 2.0 (итерация 1) ──
{
  const col = (t: MyTask) => boardItem(t, ME, NOW)?.col ?? null;
  // NOW = пн 21.12 12:00 МСК
  assert.equal(col(task({ deadline: at(NOW - DAY) })), 'burning');
  assert.equal(col(task({ deadline: at(NOW - 40 * DAY) })), 'backlog');
  assert.equal(col(task({ deadline: at(NOW + 3600_000) })), 'today');
  assert.equal(col(task({ deadline: at(NOW + DAY) })), 'tomorrow');
  assert.equal(col(task({ deadline: at(NOW + 4 * DAY) })), 'week', 'пятница — эта неделя');
  assert.equal(col(task({ deadline: at(NOW + 7 * DAY) })), 'later', 'следующий понедельник — позже');
  assert.equal(col(task({})), 'later');
  assert.equal(col(task({ status: 1, deadline: at(NOW + 4 * DAY) })), 'waiting', 'новая, не принята');
  assert.equal(col(task({ status: 4 })), 'control', 'я сдал');
  assert.equal(col(task({ responsibleId: '300', creatorId: ME, status: 4 })), 'waiting');
  assert.equal(col(task({ responsibleId: '300', creatorId: ME, status: 4, changedAt: at(NOW - 31 * DAY) })), 'backlog');
  assert.equal(col(task({ status: 5, closedAt: at(NOW - 2 * DAY) })), 'done');
  assert.equal(col(task({ status: 5, closedAt: at(NOW - 9 * DAY) })), null, 'старше 7 дней — не на доске');
  const help = boardItem(task({ responsibleId: '300', accomplices: [ME], deadline: at(NOW - DAY) }), ME, NOW)!;
  assert.equal(help.col, 'burning');
  assert.equal(help.group, 'help', 'соисполнитель — своя группа, свёрнута');
  assert.equal(boardItem(task({ responsibleId: '300', creatorId: ME }), ME, NOW)!.group, 'delegated');
  assert.equal(boardItem(task({ status: 2 }), ME, NOW)!.statusCol, 'progress');
  assert.equal(boardItem(task({ status: 6 }), ME, NOW)!.statusCol, 'deferred');
  assert.equal(relDeadline(at(NOW + 3 * 3600_000), NOW), 'сегодня 15:00');
  assert.equal(relDeadline(at(NOW + DAY), NOW), 'завтра 12:00');
  assert.equal(relDeadline(at(NOW + 4 * DAY), NOW), 'пт 12:00');
  assert.equal(relDeadline(at(NOW - 3 * DAY), NOW), '−3 дн.');
  assert.equal(new Date(mskWeekStart(NOW)).toISOString(), '2026-12-20T21:00:00.000Z', 'понедельник 00:00 МСК');
  // Загрузка
  assert.equal(meetingMinutes([
    { start: '2026-12-21T07:00:00Z', end: '2026-12-21T08:00:00Z' }, // 10–11
    { start: '2026-12-21T07:30:00Z', end: '2026-12-21T08:30:00Z' }, // пересекается → 10–11:30
    { start: '2026-12-21T03:00:00Z', end: '2026-12-21T06:00:00Z' }, // 6–9 → в окне 8–9 = 60
    { start: '2026-12-21T00:00:00Z', end: '2026-12-22T00:00:00Z', allDay: true },
  ], mskDayStart(NOW)), 150);
  assert.deepEqual(dayLoad(10, 120), { taskMin: 300, meetingMin: 120, totalMin: 420, capacityMin: 480, pct: 88, tone: 'warn' });
  assert.equal(dayLoad(4, 0).tone, 'ok');
  assert.equal(dayLoad(20, 0).tone, 'over');
  const items = buildBoard([task({ deadline: at(NOW - DAY) }), task({ deadline: at(NOW + 3600_000) }), task({ deadline: at(NOW + DAY) }),
    task({ responsibleId: '300', accomplices: [ME], deadline: at(NOW + 3600_000) })], ME, NOW);
  assert.equal(dayTasks(items, mskDayStart(NOW), NOW).length, 2, 'сегодня: горящая + срок сегодня, без соисполнительства');
  assert.equal(dayTasks(items, mskDayStart(NOW) + DAY, NOW).length, 1);
  // Плитки
  const t = doneTiles([
    { day: '2026-12-21', n: 2, withDeadline: 2, onTime: 1 },
    { day: '2026-12-20', n: 3, withDeadline: 2, onTime: 2 },
    { day: '2026-12-01', n: 5, withDeadline: 4, onTime: 4 },
    { day: '2026-11-01', n: 9, withDeadline: 9, onTime: 0 },
  ], NOW);
  assert.equal(t.today, 2);
  assert.equal(t.week, 2, 'вс 20.12 — прошлая неделя');
  assert.equal(t.onTimePct, 88, '7 из 8 за 30 дней');
  assert.equal(t.spark.length, 14);
  assert.deepEqual(t.spark.slice(-2), [3, 2]);
}

console.log('my-tasks: OK');

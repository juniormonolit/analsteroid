/**
 * Тесты модуля событий канбана логистов v2 — чистые функции, без БД и сети.
 *  1. Разбор задачи Битрикса (camelCase и UPPER, мета-статусы, даты) и переход «было → стало».
 *  2. Дубли между вебхуком и payload_raw, переход из строки payload_raw.
 *  3. Циклы (методика Пульта снабжения): ответ 4/5, возобновление = новый цикл, skip_take, рабочие часы.
 *  4. SLA: ok / горит / просрочен / не идёт после ответа; через выходные.
 *  5. Чат: кто писал последним.
 *
 * Запуск: node --experimental-strip-types --import ./scripts/ts-resolve-register.mjs features/logist-kanban/engine/events/events.test.ts
 */
import assert from 'node:assert/strict';
import { OPEN_UNKNOWN, type JournalRow } from './contract';
import { bxDate, diffSnapshot, isDuplicate, knownFromJournal, parseBxTask, parseStatus, payloadTransition } from './snapshot';
import { answerHours, buildTaskCycles, slaState } from './cycles';
import { addWorkHours, isWorkTimeNow, workHoursBetween } from './worktime';
import { chatsDue, summarizeChat } from './chat';
import { taskEventFromBody } from './body';

let passed = 0;
function test(name: string, fn: () => void) {
  try { fn(); passed++; } catch (e) { console.error(`✗ ${name}`); throw e; }
}
/** МСК «2026-12-03 10:00» → ISO */
const msk = (s: string) => new Date(`${s.replace(' ', 'T')}:00+03:00`).toISOString();

const row = (p: Partial<JournalRow> & { at: string }): JournalRow => ({
  taskId: 1, groupId: 10, statusFrom: null, statusTo: null, responsibleFrom: null, responsibleTo: null,
  changedBy: null, source: 'webhook', sourceRef: null, event: null, ...p,
});

// ── 1. разбор ───────────────────────────────────────────────────────────────────────────
test('статус: реальный главнее мета, только мета → OPEN_UNKNOWN', () => {
  assert.equal(parseStatus({ STATUS: '-1', REAL_STATUS: '3' }), 3);
  assert.equal(parseStatus({ status: '4', subStatus: '-1' }), 4);
  assert.equal(parseStatus({ STATUS: '-2' }), OPEN_UNKNOWN);
  assert.equal(parseStatus({}), null);
});
test('даты Битрикса: ISO с зоной и русский формат (МСК)', () => {
  assert.equal(bxDate('2026-12-03T10:00:00+03:00'), '2026-12-03T07:00:00.000Z');
  assert.equal(bxDate('03.12.2026 10:00:00'), '2026-12-03T07:00:00.000Z');
  assert.equal(bxDate(''), null);
  assert.equal(bxDate('мусор'), null);
});
test('parseBxTask: camelCase tasks.task.get, без названия', () => {
  const s = parseBxTask({ id: '55', groupId: '10', status: '3', responsibleId: '7', createdBy: '8', title: 'ул. Ленина, +7…',
    statusChangedDate: '2026-12-03T11:00:00+03:00', statusChangedBy: '7', chatId: '900' })!;
  assert.equal(s.taskId, 55); assert.equal(s.groupId, 10); assert.equal(s.status, 3); assert.equal(s.responsibleId, 7);
  assert.equal(s.chatId, 900); assert.equal(s.statusChangedAt, msk('2026-12-03 11:00'));
  assert.ok(!JSON.stringify(s).includes('Ленина'));
});
test('diff: впервые увидена → from null; без изменений → null; смена статуса → момент STATUS_CHANGED_DATE', () => {
  const snap = parseBxTask({ id: 1, groupId: 10, status: 2, responsibleId: 7, createdDate: '2026-12-03T10:00:00+03:00' })!;
  const r0 = diffSnapshot(null, snap, 'webhook', { fallbackAt: msk('2026-12-03 12:00') })!;
  assert.equal(r0.statusFrom, null); assert.equal(r0.statusTo, 2); assert.equal(r0.at, msk('2026-12-03 10:00'));
  assert.equal(diffSnapshot({ status: 2, responsibleId: 7, at: r0.at }, snap, 'poll', { fallbackAt: msk('2026-12-03 12:00') }), null);
  const s4 = parseBxTask({ id: 1, groupId: 10, status: 4, responsibleId: 7, statusChangedDate: '2026-12-03T11:30:00+03:00', statusChangedBy: '7' })!;
  const r1 = diffSnapshot({ status: 2, responsibleId: 7, at: r0.at }, s4, 'webhook', { fallbackAt: msk('2026-12-03 12:00') })!;
  assert.equal(r1.statusFrom, 2); assert.equal(r1.statusTo, 4); assert.equal(r1.at, msk('2026-12-03 11:30')); assert.equal(r1.changedBy, 7);
});
test('diff: мета «открыта» при открытой — не изменение; при 4 — возобновление в 2', () => {
  const meta = parseBxTask({ ID: 1, STATUS: '-1', RESPONSIBLE_ID: '7' })!;
  assert.equal(diffSnapshot({ status: 3, responsibleId: 7, at: null }, meta, 'poll', { fallbackAt: msk('2026-12-03 12:00') }), null);
  const r = diffSnapshot({ status: 4, responsibleId: 7, at: null }, meta, 'poll', { fallbackAt: msk('2026-12-03 12:00') })!;
  assert.equal(r.statusTo, 2); assert.equal(r.at, msk('2026-12-03 12:00'));
});
test('diff: смена исполнителя без смены статуса; момент не раньше известного', () => {
  const s = parseBxTask({ id: 1, status: 3, responsibleId: 9, changedDate: '2026-12-03T09:00:00+03:00', changedBy: '5' })!;
  const r = diffSnapshot({ status: 3, responsibleId: 7, at: msk('2026-12-03 10:00') }, s, 'webhook', { fallbackAt: msk('2026-12-03 12:00') })!;
  assert.equal(r.responsibleFrom, 7); assert.equal(r.responsibleTo, 9); assert.equal(r.statusFrom, 3); assert.equal(r.statusTo, 3);
  assert.equal(r.at, msk('2026-12-03 10:00')); assert.equal(r.changedBy, 5);
});

// ── 2. payload_raw и дубли ──────────────────────────────────────────────────────────────
test('payload_raw: prev/task → переход; ONTASKADD → впервые; без prev → сравнивать с журналом', () => {
  const t = payloadTransition({ id: 1, taskId: 5, event: 'ONTASKUPDATE', receivedAt: msk('2026-12-03 11:00'),
    prev: { REAL_STATUS: '3', RESPONSIBLE_ID: '7' }, task: { REAL_STATUS: '4', RESPONSIBLE_ID: '7', GROUP_ID: '10' } }, null)!;
  assert.deepEqual(t.known, { status: 3, responsibleId: 7, at: null });
  assert.equal(t.snap.status, 4); assert.equal(t.snap.groupId, 10);
  const add = payloadTransition({ id: 2, taskId: 5, event: 'ONTASKADD', receivedAt: msk('2026-12-03 09:00'), prev: null, task: { STATUS: '2' } }, 10)!;
  assert.equal(add.known, null); assert.equal(add.snap.groupId, 10);
  const noPrev = payloadTransition({ id: 3, taskId: 5, event: 'ONTASKUPDATE', receivedAt: msk('2026-12-03 09:00'), prev: null, task: { STATUS: '2' } }, 10)!;
  assert.equal(noPrev.known, undefined);
});
test('дубль: тот же «стал» в ±15 мин; другой статус или далеко — не дубль', () => {
  const web = row({ at: msk('2026-12-03 11:00'), statusFrom: 3, statusTo: 4 });
  assert.ok(isDuplicate(row({ at: msk('2026-12-03 11:04'), statusFrom: 3, statusTo: 4, source: 'payload_raw' }), [web]));
  assert.ok(isDuplicate(row({ at: msk('2026-12-03 11:04'), statusFrom: 2, statusTo: 4, source: 'payload_raw' }), [web]));
  assert.ok(!isDuplicate(row({ at: msk('2026-12-03 11:04'), statusFrom: 4, statusTo: 5 }), [web]));
  assert.ok(!isDuplicate(row({ at: msk('2026-12-03 11:40'), statusFrom: 3, statusTo: 4 }), [web]));
  // смена статуса и исполнителя: дубль только если обе нашлись
  assert.ok(!isDuplicate(row({ at: msk('2026-12-03 11:02'), statusFrom: 3, statusTo: 4, responsibleFrom: 7, responsibleTo: 9 }), [web]));
});
test('knownFromJournal: последнее по времени', () => {
  const k = knownFromJournal([row({ at: msk('2026-12-03 12:00'), statusTo: 4, responsibleTo: 7 }), row({ at: msk('2026-12-03 10:00'), statusTo: 2 })])!;
  assert.equal(k.status, 4); assert.equal(knownFromJournal([]), null);
});

// ── 3. циклы ────────────────────────────────────────────────────────────────────────────
test('рабочие часы: вечер и выходные не считаются', () => {
  assert.equal(workHoursBetween(msk('2026-12-03 10:00'), msk('2026-12-03 12:30')), 2.5);
  // пятница 17:00 → понедельник 10:00 = 1 + 1
  assert.equal(workHoursBetween(msk('2026-12-04 17:00'), msk('2026-12-07 10:00')), 2);
  assert.equal(addWorkHours(msk('2026-12-04 17:00'), 3).toISOString(), msk('2026-12-07 11:00'));
  assert.ok(isWorkTimeNow(msk('2026-12-03 10:00'))); assert.ok(!isWorkTimeNow(msk('2026-12-05 10:00')));
});
test('цикл: взял → ответ (4) → принято (5)', () => {
  const c = buildTaskCycles([
    row({ at: msk('2026-12-03 10:00'), statusTo: 2, responsibleTo: 7 }),
    row({ at: msk('2026-12-03 10:30'), statusFrom: 2, statusTo: 3, responsibleFrom: 7, responsibleTo: 7 }),
    row({ at: msk('2026-12-03 12:00'), statusFrom: 3, statusTo: 4, responsibleFrom: 7, responsibleTo: 7 }),
    row({ at: msk('2026-12-03 13:00'), statusFrom: 4, statusTo: 5, responsibleFrom: 7, responsibleTo: 7 }),
  ], msk('2026-12-03 10:00'));
  assert.equal(c.length, 1);
  assert.deepEqual([c[0]!.takeH, c[0]!.execH, c[0]!.answerH, c[0]!.cycleH, c[0]!.skipTake, c[0]!.answeredBy], [0.5, 1.5, 2, 3, false, 7]);
});
test('возобновление (4 → 2) = новый цикл от момента возврата; ответ сразу в 5 — skip_take', () => {
  const c = buildTaskCycles([
    row({ at: msk('2026-12-03 11:00'), statusFrom: 2, statusTo: 4, responsibleTo: 7, responsibleFrom: 7 }),
    row({ at: msk('2026-12-03 14:00'), statusFrom: 4, statusTo: 2, changedBy: 8 }),
    row({ at: msk('2026-12-04 10:00'), statusFrom: 2, statusTo: 5 }),
  ], msk('2026-12-03 10:00'));
  assert.equal(c.length, 2);
  assert.equal(c[0]!.answerH, 1); assert.equal(c[0]!.reopen, msk('2026-12-03 14:00')); assert.equal(c[0]!.reopenBy, 8);
  assert.equal(c[0]!.cycleH, null);
  assert.equal(c[1]!.start, msk('2026-12-03 14:00')); assert.equal(c[1]!.answerH, 5); assert.equal(c[1]!.skipTake, true);
  assert.equal(c[1]!.cycleH, 5); assert.equal(c[1]!.takeH, null);
});
test('журнал с неточным «было» (вебхук пропустил 4): 2→5 после 2→4 — принято, не новый ответ', () => {
  const c = buildTaskCycles([
    row({ at: msk('2026-12-03 11:00'), statusFrom: 2, statusTo: 4, source: 'payload_raw' }),
    row({ at: msk('2026-12-03 12:00'), statusFrom: 2, statusTo: 5 }),
  ], msk('2026-12-03 10:00'));
  assert.equal(c.length, 1); assert.equal(c[0]!.answer, msk('2026-12-03 11:00')); assert.equal(c[0]!.accept, msk('2026-12-03 12:00'));
});
test('строки без смены статуса (только исполнитель) циклы не трогают', () => {
  const c = buildTaskCycles([row({ at: msk('2026-12-03 11:00'), statusFrom: 2, statusTo: 2, responsibleFrom: 7, responsibleTo: 9 })], null);
  assert.equal(c.length, 1); assert.equal(c[0]!.answer, null); assert.equal(c[0]!.start, msk('2026-12-03 11:00'));
});
test('время ответа: отвечен — answerH; ждёт — часы на сейчас', () => {
  const open = buildTaskCycles([row({ at: msk('2026-12-03 10:00'), statusTo: 2 })], msk('2026-12-03 10:00'));
  assert.deepEqual(answerHours(open, msk('2026-12-03 11:15')), { hours: 1.25, answered: false });
  assert.equal(answerHours([], msk('2026-12-03 11:15')), null);
});

// ── 4. SLA ──────────────────────────────────────────────────────────────────────────────
test('SLA 3 ч: ok → горит (≤1 ч) → просрочен; после ответа не идёт', () => {
  const c = buildTaskCycles([row({ at: msk('2026-12-03 10:00'), statusTo: 2 })], msk('2026-12-03 10:00'));
  assert.equal(slaState(c, 2, msk('2026-12-03 11:00')).state, 'ok');
  const hot = slaState(c, 2, msk('2026-12-03 12:30'));
  assert.equal(hot.state, 'hot'); assert.equal(hot.leftHours, 0.5); assert.equal(hot.deadline, msk('2026-12-03 13:00'));
  const over = slaState(c, 3, msk('2026-12-03 14:00'));
  assert.equal(over.state, 'overdue'); assert.equal(over.leftHours, -1);
  assert.equal(slaState(c, 4, msk('2026-12-03 14:00')).state, 'none');
  const answered = buildTaskCycles([row({ at: msk('2026-12-03 11:00'), statusFrom: 2, statusTo: 4 })], msk('2026-12-03 10:00'));
  assert.equal(slaState(answered, 2, msk('2026-12-03 14:00')).state, 'none');
});
test('SLA: дедлайн через выходные, своя норма очереди', () => {
  const c = buildTaskCycles([], msk('2026-12-04 17:00'));
  const s = slaState(c, 2, msk('2026-12-05 12:00'), { hours: 4 });
  assert.equal(s.deadline, msk('2026-12-07 12:00')); assert.equal(s.state, 'ok'); assert.equal(s.leftHours, 3);
  assert.equal(slaState(c, 2, msk('2026-12-05 12:00'), { hours: 2 }).state, 'hot');
});

// ── 5. чат ──────────────────────────────────────────────────────────────────────────────
test('чат: последним писал менеджер / логист; системные не в счёт', () => {
  const people = { managerIds: [8], logistIds: [7] };
  const s = summarizeChat([
    { authorId: 7, at: msk('2026-12-03 10:00'), hasContent: true },
    { authorId: 8, at: msk('2026-12-03 11:00'), hasContent: true },
    { authorId: 0, at: msk('2026-12-03 12:00'), hasContent: true },
  ], people);
  assert.equal(s.managerAnswered, true); assert.equal(s.logistAnswered, false);
  assert.equal(s.lastMessageAt, msk('2026-12-03 11:00')); assert.equal(s.lastLogistAt, msk('2026-12-03 10:00'));
  const e = summarizeChat([], people);
  assert.equal(e.lastAuthorRole, null); assert.equal(e.managerAnswered, false);
  assert.equal(summarizeChat([{ authorId: 99, at: msk('2026-12-03 10:00'), hasContent: true }], people).lastAuthorRole, 'other');
});

test('чат пора перечитать: есть чат и прошло ≥30 мин или не читали', () => {
  const snap = (taskId: number, chatId: number | null) => parseBxTask({ id: taskId, chatId })!;
  const now = Date.parse(msk('2026-12-03 12:00'));
  const due = chatsDue([snap(1, 11), snap(2, 12), snap(3, null), snap(4, 14)],
    new Map([[1, msk('2026-12-03 11:20')], [2, msk('2026-12-03 11:45')], [4, null]]), now);
  assert.deepEqual(due.map(s => s.taskId), [1, 4]);
});

// ── 6. тело вебхука ─────────────────────────────────────────────────────────────────────
test('тело вебхука: form-data и JSON, комментарий — TASK_ID, мусор — null', () => {
  assert.deepEqual(taskEventFromBody({ event: 'ONTASKUPDATE', 'data[FIELDS_AFTER][ID]': '555' }), { event: 'ONTASKUPDATE', taskId: 555 });
  assert.deepEqual(taskEventFromBody({ event: 'ONTASKCOMMENTADD', 'data[FIELDS_AFTER][ID]': '0', 'data[FIELDS_AFTER][TASK_ID]': '555' }),
    { event: 'ONTASKCOMMENTADD', taskId: 555 });
  assert.deepEqual(taskEventFromBody({ event: 'OnTaskAdd', data: { FIELDS_AFTER: { ID: 7 } } }), { event: 'ONTASKADD', taskId: 7 });
  assert.equal(taskEventFromBody({ event: 'ONCRMDEALUPDATE', 'data[FIELDS][ID]': '1' }), null);
  assert.equal(taskEventFromBody({ event: 'ONTASKUPDATE', 'data[FIELDS_AFTER][ID]': 'abc' }), null);
});

console.log(`✓ logist events: ${passed} тестов`);

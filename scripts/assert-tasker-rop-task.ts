// «Задача РОПу» (отзыв руководителей 17.12, миграция 331): разбор запроса формы, заголовок/описание, статусы без замера,
// вкладка «РОПы», исключение из аналитики показателей. npm run test:tasker (без БД).
import assert from 'node:assert/strict';
import { parseRopTask, ropDeadlineIso, RopTaskInputError, ropTaskDescription, ropTaskTitle } from '../features/tasker/ropTask';
import { isMeasuredKind, isServiceTopicKind } from '../features/tasker/types';
import { isMetricTask } from '../features/tasker/engine/analyticsCore';
import { taskGroup } from '../features/tasker/executorGroup';
import { ropTaskStatus } from '../features/tasker/engine/control';

const ok = { ropBitrixId: '1234', body: '  Разобрать просадку газобетона  ', deadline: '2026-12-18T17:50', clientKey: 'abcdef123' };

// ── разбор ──
const r = parseRopTask(ok);
assert.equal(r.ropBitrixId, '1234');
assert.equal(r.body, 'Разобрать просадку газобетона');
assert.equal(r.metricId, null);
assert.equal(r.period, null, 'без показателя период не нужен');
assert.equal(parseRopTask({ ...ok, metricId: 'cr', period: { from: '2026-12-01', to: '2026-12-17' } }).period?.to, '2026-12-17');
const bad = (x: unknown, re: RegExp) => assert.throws(() => parseRopTask(x), (e: unknown) => e instanceof RopTaskInputError && re.test((e as Error).message));
bad({ ...ok, ropBitrixId: '' }, /РОПа/);
bad({ ...ok, body: '   ' }, /что сделать/);
bad({ ...ok, deadline: '' }, /срок/);
bad({ ...ok, clientKey: 'x' }, /ключа/);
bad({ ...ok, metricId: 'cr', period: { from: '2026-12-17', to: '2026-12-01' } }, /период/);

// Срок — московское время пикера, не часовой пояс сервера
assert.equal(ropDeadlineIso('2026-12-18T17:50'), '2026-12-18T14:50:00.000Z');

// ── заголовок / описание ──
assert.equal(ropTaskTitle('[B]Разобрать[/B] просадку\nвторая строка', null), 'Задача РОПу: Разобрать просадку');
assert.equal(ropTaskTitle('Текст', 'Газобетон'), 'Задача РОПу: Газобетон — Текст');
assert.ok(ropTaskTitle('х'.repeat(300), null).length <= 100);
const d = ropTaskDescription({
  body: 'Что сделать', taskerUrl: 'https://x/tasker?task=1', marker: 'TSK-rop-abc', creatorName: 'Осипов Сергей',
  figures: { metricLabel: 'Газобетон', periodLabel: '01.12.2026 — 17.12.2026', depts: [{ name: 'ОП-1', value: '1 200 000 ₽' }], managers: [{ name: 'Иванов', value: '10 ₽' }] },
});
assert.match(d, /Газобетон\[\/B\] за 01\.12\.2026/);
assert.match(d, /отдел ОП-1: \[B\]1 200 000 ₽/);
assert.match(d, /Иванов — 10 ₽/);
assert.match(d, /принимает постановщик/);
assert.ok(!/По менеджерам/.test(ropTaskDescription({ body: 'x', taskerUrl: 'u', marker: 'm', creatorName: 'c', figures: null })));

// ── статусы: без «На замере» и итога замера ──
assert.equal(ropTaskStatus(null), 'new');
assert.equal(ropTaskStatus(2), 'new');
assert.equal(ropTaskStatus(3), 'in_progress');
assert.equal(ropTaskStatus(4), 'review', 'РОП сдал — ждёт приёмки постановщиком');
assert.equal(ropTaskStatus(5), 'done', 'принята — «Завершена», не «На замере»');
assert.equal(ropTaskStatus(7), 'done');

// ── вид ──
assert.equal(isMeasuredKind('rop'), false);
assert.equal(isMeasuredKind('practice'), true);
assert.equal(isMeasuredKind(null), true);
assert.equal(isMeasuredKind('deal'), false);
assert.equal(isServiceTopicKind('rop'), true);
assert.equal(isServiceTopicKind('metric'), false);
assert.equal(isMetricTask({ kind: 'rop' }), false, 'в аналитике показателей «Задачи РОПу» нет');
assert.equal(isMetricTask({ kind: 'theory' }), true);
assert.equal(taskGroup({ kind: 'rop', managerId: '1234', executorId: '1234' }, { logistics: new Set(), rops: new Set() }), 'rops');

console.log('assert-tasker-rop-task: OK');

/**
 * Assert-скрипт: движок задач-запросов логистам v2 — чистые функции (mapper.ts), БЕЗ сети и БД.
 *  1. Разбор заголовка БП «Товарная группа | объём | адрес…», свободный текст, самовывоз «Париж».
 *  2. Статус Битрикса → колонка доски, мета-статусы.
 *  3. can: кто может взять / ответить / спросить / вернуть / принять / переназначить.
 *  4. «Ждёт ответа менеджера» по хвосту чата.
 *  5. Циклы по переходам статуса (ответ = →4, возврат = 4→открыта).
 *  6. noopReason: статус уже сменили в Битриксе — действие без ошибки.
 *  7. Поиск.
 *
 * Запуск: node --experimental-strip-types --import ./scripts/ts-resolve-register.mjs features/logist-kanban/engine/tasks/__tests__/assert-tasks.ts
 * (заголовки в тестах выдуманные — без реальных адресов/телефонов).
 */
import assert from 'node:assert/strict';
import { boardColumnOf, canOf, kindOfUf, onBoardInPeriod, columnOf, cyclesOf, matchesQuery, median, noopReason, normStatus, parseTitle, waitingManagerOf, type CanViewer } from '../mapper';
import { requestMetaOf } from '../description';
import { ruleOf, sectionPersonMatch } from '../sections';

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n++; void name; };

// 1. заголовок
t('БП: группа | объём | адрес', () => {
  const x = parseTitle('Газобетон | 24 м3 | улица Тестовая, Подмосковье, Московская област...');
  assert.equal(x.productGroup, 'Газобетон');
  assert.equal(x.volume, '24 м3');
  assert.equal(x.address, 'улица Тестовая, Подмосковье, Московская област...');
  assert.equal(x.free, false);
  assert.equal(x.pickup, false);
});
t('без адреса', () => {
  const x = parseTitle('Газобетон | 1,25 м3');
  assert.deepEqual([x.productGroup, x.volume, x.address], ['Газобетон', '1,25 м3', null]);
});
t('разные единицы и «не назвал объём»', () => {
  for (const v of ['500 шт', '3 тн', '200 упак', '12м3', '1 000 м2', 'Не назвал объём', '9 тн', '40 лист', '3 поддон', '100 мешок (2)', '20-30 м3', '2 Биг-бэг', '150 м3 Гостбетон']) {
    assert.equal(parseTitle(`Щебень | ${v} | Город`).volume, v, v);
  }
});
t('адрес, начинающийся с номера, — не объём', () => {
  const x = parseTitle('Газобетон | 12, улица Пробная, Город');
  assert.equal(x.volume, null);
  assert.equal(x.address, '12, улица Пробная, Город');
});
t('без объёма: вторая часть — адрес', () => {
  const x = parseTitle('Асфальтная крошка | Город, улица Пробная');
  assert.equal(x.volume, null);
  assert.equal(x.address, 'Город, улица Пробная');
});
t('Париж = самовывоз', () => {
  const x = parseTitle('Керамзит | Не назвал объём | Париж, улица Пробная, Город, ...');
  assert.equal(x.pickup, true);
});
t('свободный текст', () => {
  for (const s of ['Сделка #123456 (2)', 'ПОСМОТРИ ЗАДАЧУ Доставка бетона', 'с Тимура блоки газобетон - 15 м3', '', '50м3 газика | пока надо']) {
    const x = parseTitle(s);
    assert.equal(x.free, true, s);
    assert.equal(x.productGroup, null);
    assert.equal(x.raw, s);
  }
});
t('пробелы и пустые части', () => {
  const x = parseTitle('  Бетон и раствор  |  6 м3 |  ');
  assert.deepEqual([x.productGroup, x.volume, x.address], ['Бетон и раствор', '6 м3', null]);
});

// 2. статусы и колонки
t('колонки', () => {
  assert.equal(columnOf(1), 'new');
  assert.equal(columnOf(2), 'new');
  assert.equal(columnOf(3), 'in_work');
  assert.equal(columnOf(6), 'in_work');
  assert.equal(columnOf(4), 'control');
  assert.equal(columnOf(5), 'done');
  assert.equal(columnOf(7), 'done');
});
t('мета-статусы и REAL_STATUS', () => {
  assert.equal(normStatus('-1'), 2);
  assert.equal(normStatus('-2', '2'), 2);
  assert.equal(normStatus('-3', '3'), 3);
  assert.equal(normStatus('4'), 4);
  assert.equal(normStatus(null), 2);
});

// 3. can
const logist: CanViewer = { me: '10', all: false, isLogist: true, isLogistLead: false, groupIds: new Set([13]) };
const other: CanViewer = { me: '11', all: false, isLogist: true, isLogistLead: false, groupIds: new Set([7]) };
const lead: CanViewer = { me: '12', all: false, isLogist: true, isLogistLead: true, groupIds: new Set([13]) };
const manager: CanViewer = { me: '20', all: false, isLogist: false, isLogistLead: false, groupIds: new Set() };
const task = (status: 1 | 2 | 3 | 4 | 5 | 6 | 7, responsibleId: string | null = '10') => ({ groupId: 13, status, responsibleId, createdBy: '20' });
t('исполнитель: ответ и вопрос, не взять', () => {
  const c = canOf(task(3), logist);
  assert.deepEqual([c.take, c.answer, c.ask, c.return, c.accept, c.reassign, c.message], [false, true, true, false, false, false, true]);
});
t('логист проекта берёт чужую, логист другого проекта — нет', () => {
  assert.equal(canOf(task(2, '99'), logist).take, true);
  assert.equal(canOf(task(2, '99'), logist).answer, false);
  assert.equal(canOf(task(2, '99'), other).take, false);
});
t('ждёт контроля: логист не отвечает, менеджер принимает/возвращает', () => {
  const l = canOf(task(4), logist);
  assert.deepEqual([l.answer, l.ask, l.take], [false, false, false]);
  const m = canOf(task(4), manager);
  assert.deepEqual([m.accept, m.return, m.answer, m.take], [true, true, false, false]);
  assert.equal(canOf(task(3), manager).accept, false);
});
t('руководитель логистов переназначает и берёт, закрытую — нет', () => {
  assert.equal(canOf(task(3), lead).reassign, true);
  assert.equal(canOf(task(3), lead).take, true);
  assert.equal(canOf(task(5), lead).reassign, false);
  assert.equal(canOf(task(5), lead).take, false);
});
t('цену конкурента вписывает только постановщик, пока запрос не закрыт', () => {
  assert.equal(canOf(task(3), manager).competitor, true);
  assert.equal(canOf(task(4), manager).competitor, true);
  assert.equal(canOf(task(5), manager).competitor, false);
  assert.equal(canOf(task(3), logist).competitor, false);
  assert.equal(canOf(task(3), lead).competitor, false);
});
t('без Bitrix id ничего не берёт', () => {
  const c = canOf(task(2, '99'), { ...lead, me: null });
  assert.equal(c.take, false);
  assert.equal(c.answer, false);
});

// 4. ждёт ответа менеджера
const msg = (authorId: string, at: string, system = false) => ({ authorId, at, system });
t('последнее живое — исполнителя → ждёт менеджера', () => {
  assert.equal(waitingManagerOf(3, '10', '20', [msg('20', '2026-12-04T08:00:00Z'), msg('10', '2026-12-04T09:00:00Z'), msg('0', '2026-12-04T10:00:00Z', true)]), true);
});
t('менеджер ответил → не ждёт', () => {
  assert.equal(waitingManagerOf(3, '10', '20', [msg('10', '2026-12-04T09:00:00Z'), msg('20', '2026-12-04T09:30:00Z')]), false);
});
t('ждёт контроля / закрыта / нет сообщений / исполнитель = постановщик → нет', () => {
  assert.equal(waitingManagerOf(4, '10', '20', [msg('10', '2026-12-04T09:00:00Z')]), false);
  assert.equal(waitingManagerOf(5, '10', '20', [msg('10', '2026-12-04T09:00:00Z')]), false);
  assert.equal(waitingManagerOf(3, '10', '20', []), false);
  assert.equal(waitingManagerOf(3, '20', '20', [msg('20', '2026-12-04T09:00:00Z')]), false);
});

// 5. циклы
t('циклы: ответ, возврат, ответ, приёмка', () => {
  const c = cyclesOf([
    { at: '2026-12-01T10:00:00Z', from: 2, to: 3 },
    { at: '2026-12-01T11:00:00Z', from: 3, to: 4 },
    { at: '2026-12-01T12:00:00Z', from: 4, to: -1 },
    { at: '2026-12-01T13:00:00Z', from: 2, to: 4 },
    { at: '2026-12-01T14:00:00Z', from: 4, to: 5 },
  ]);
  assert.deepEqual(c, {
    n: 2, returns: 1, firstAnswerAt: '2026-12-01T11:00:00Z', lastAnswerAt: '2026-12-01T13:00:00Z',
    startedAt: '2026-12-01T10:00:00Z', reopenedAt: '2026-12-01T12:00:00Z',
  });
});
t('возобновление закрытой — тоже reopenedAt, но не цикл', () => {
  const c = cyclesOf([{ at: '2026-12-02T10:00:00Z', from: 5, to: 2 }]);
  assert.equal(c.reopenedAt, '2026-12-02T10:00:00Z');
  assert.equal(c.returns, 0);
});
t('возобновлённые: обычный путь «новая → выполняется → ждёт контроля → закрыта» — не возобновление', () => {
  const c = cyclesOf([
    { at: '2026-12-16T13:23:00Z', from: 2, to: 3 },
    { at: '2026-12-16T13:27:00Z', from: 3, to: 4 },
    { at: '2026-12-16T13:32:00Z', from: 4, to: 5 },
    { at: '2026-12-16T13:32:00Z', from: 4, to: 5 }, // повтор события — ничего не меняет
  ]);
  assert.equal(c.reopenedAt, null);
  assert.equal(c.returns, 0);
});
t('возобновлённые: реальная история 188469 (принял → возобновил ×3) — последнее возобновление', () => {
  const c = cyclesOf([
    { at: '2026-12-16T13:00:00Z', from: 2, to: 3 }, { at: '2026-12-16T13:02:00Z', from: 3, to: 4 },
    { at: '2026-12-16T13:03:00Z', from: 4, to: 5 }, { at: '2026-12-16T13:03:30Z', from: 5, to: 2 },
    { at: '2026-12-16T13:29:00Z', from: 2, to: 3 }, { at: '2026-12-16T13:31:00Z', from: 3, to: 4 },
    { at: '2026-12-16T13:32:00Z', from: 4, to: 5 }, { at: '2026-12-16T14:53:00Z', from: 5, to: 2 },
    { at: '2026-12-17T07:20:00Z', from: 2, to: 3 }, { at: '2026-12-17T07:42:00Z', from: 4, to: 5 },
  ]);
  assert.equal(c.reopenedAt, '2026-12-16T14:53:00Z');
  assert.equal(c.returns, 0); // цикл Пульта — только 4 → открыта
});
t('событий нет / недоступны', () => {
  const none = { firstAnswerAt: null, lastAnswerAt: null, startedAt: null, reopenedAt: null };
  assert.deepEqual(cyclesOf([]), { n: 1, returns: 0, ...none });
  assert.deepEqual(cyclesOf(null), { n: 1, returns: null, ...none });
});

// 5б. доска «как в Битриксе» (17.12): колонки, тип запроса, права у не-запросов, медиана
t('колонка доски: запрос — статус × тип, остальное — раздел', () => {
  assert.equal(boardColumnOf({ section: 'request', column: 'new', requestKind: 'cheaper' }), 'new:cheaper');
  assert.equal(boardColumnOf({ section: 'request', column: 'done', requestKind: null }), 'done:supply');
  assert.equal(boardColumnOf({ section: 'correction', column: 'control', requestKind: null }), 'correction');
});
t('тип запроса по таблице товаров', () => {
  const desc = (comp: string, ours = '20000 руб') => `[B]Менеджер:[/B] X\n[B]Продукция из товаров:[/B]\n[TABLE][TR][TD][B]Товар[/B][/TD][TD][B]Кол-во[/B][/TD][TD][B]Наша цена[/B][/TD][TD][B]Сумма[/B][/TD][TD][B]Цена конкурента[/B][/TD][/TR][TR][TD]ФЛ 10-24[/TD][TD]1 шт[/TD][TD]${ours}[/TD][TD]20 000.00 руб[/TD][TD]${comp}[/TD][/TR][/TABLE]\n[B]Общая сумма по всем товарам:[/B] 0.00 руб`;
  assert.deepEqual(requestMetaOf(desc('не указана')), { kind: 'supply', goodsSum: 20000 });
  assert.equal(requestMetaOf(desc('18000 руб')).kind, 'cheaper');
  assert.equal(requestMetaOf(desc('21000 руб')).kind, 'supply');
  assert.equal(requestMetaOf(desc('0 руб')).kind, 'supply');
  assert.equal(requestMetaOf(desc('Нет цены')).kind, 'supply');
  assert.deepEqual(requestMetaOf(''), { kind: null, goodsSum: null });
});
t('не запрос: взять и переназначить нельзя, ответить — исполнитель', () => {
  const lead: CanViewer = { me: '1', all: true, isLogist: true, isLogistLead: true, groupIds: new Set([38]) };
  const c = canOf({ groupId: 38, status: 2, responsibleId: '1', createdBy: '5', section: 'debt' }, lead);
  assert.equal(c.take, false);
  assert.equal(c.reassign, false);
  assert.equal(c.answer, true);
  const c2 = canOf({ groupId: 49, status: 4, responsibleId: '7', createdBy: '1', section: 'correction' }, lead);
  assert.equal(c2.accept, true);
});
t('тип запроса по полю БП главнее описания', () => {
  assert.equal(kindOfUf({ ufDealStatusHasBetterPriceTime: '2026-12-07T09:45:00+03:00' }), 'cheaper');
  assert.equal(kindOfUf({ ufDealStatusSentRequestTime: '2026-12-07T09:45:00+03:00' }), 'supply');
  assert.equal(kindOfUf({}), null);
});
t('«Сделаны» — только перешедшие в «ждёт контроля» за период (Афанасьева: 7 старых → 0)', () => {
  const inP = (iso: string | null | undefined) => !!iso && iso >= '2026-12-11' && iso < '2026-12-18';
  const base = { section: 'request' as const, closedAt: null, changedAt: '2026-11-03T10:00:00Z', cycles: { lastAnswerAt: null } };
  assert.equal(onBoardInPeriod({ ...base, column: 'control', statusChangedAt: '2026-08-27T09:00:00Z' }, inP), false);
  assert.equal(onBoardInPeriod({ ...base, column: 'control', statusChangedAt: '2026-12-15T09:00:00Z' }, inP), true);
  assert.equal(onBoardInPeriod({ ...base, column: 'control', changedAt: '2026-12-16T09:00:00Z' }, inP), true); // нет даты перехода
  assert.equal(onBoardInPeriod({ ...base, column: 'in_work', statusChangedAt: '2026-08-27T09:00:00Z' }, inP), true);
  assert.equal(onBoardInPeriod({ ...base, column: 'done', closedAt: '2026-12-01T09:00:00Z' }, inP), false);
  assert.equal(onBoardInPeriod({ ...base, section: 'correction', column: 'control', statusChangedAt: '2026-06-01T09:00:00Z' }, inP), true);
});
t('правила колонок: курьеры и коррекция — логист постановщик, свои и дебиторка — исполнитель (владелец 17.12)', () => {
  const L = new Set(['2062']);
  const asCreator = { responsibleId: '900', createdBy: '2062' }, asResp = { responsibleId: '2062', createdBy: '900' };
  assert.equal(sectionPersonMatch(ruleOf('couriers').role, asCreator, L), true);
  assert.equal(sectionPersonMatch(ruleOf('couriers').role, asResp, L), false);
  assert.equal(sectionPersonMatch(ruleOf('correction').role, asCreator, L), true);
  assert.equal(sectionPersonMatch(ruleOf('own').role, asResp, L), true);
  assert.equal(sectionPersonMatch(ruleOf('debt').role, asCreator, L), false);
});
t('медиана', () => {
  assert.equal(median([]), null);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
});

// 6. noop на свежем статусе
t('ответ на задачу, которая уже ждёт контроля / закрыта — noop', () => {
  assert.ok(noopReason('answer', { bxStatus: 4, logistId: '10' }, '10'));
  assert.ok(noopReason('answer', { bxStatus: 5, logistId: '10' }, '10'));
  assert.equal(noopReason('answer', { bxStatus: 3, logistId: '10' }, '10'), null);
});
t('принять/вернуть: уже закрыта или уже в работе — noop', () => {
  assert.ok(noopReason('accept', { bxStatus: 5, logistId: '10' }, '20'));
  assert.ok(noopReason('accept', { bxStatus: 3, logistId: '10' }, '20'));
  assert.ok(noopReason('return', { bxStatus: 2, logistId: '10' }, '20'));
  assert.equal(noopReason('accept', { bxStatus: 4, logistId: '10' }, '20'), null);
  assert.equal(noopReason('return', { bxStatus: 4, logistId: '10' }, '20'), null);
});
t('взять: уже на мне — noop, сообщение — всегда', () => {
  assert.ok(noopReason('take', { bxStatus: 3, logistId: '10' }, '10'));
  assert.equal(noopReason('take', { bxStatus: 2, logistId: '99' }, '10'), null);
  assert.equal(noopReason('message', { bxStatus: 5, logistId: '10' }, '10'), null);
});

// 7. поиск
t('поиск', () => {
  const x = { id: 184413, dealId: 312345, haystack: ['Газобетон | 24 м3', 'Ёлкин Пётр'] };
  assert.ok(matchesQuery('184413', x));
  assert.ok(matchesQuery('312345', x));
  assert.ok(!matchesQuery('999999', x));
  assert.ok(matchesQuery('газобетон', x));
  assert.ok(matchesQuery('елкин', x));
  assert.ok(matchesQuery('  ', x));
});

console.log(`assert-tasks: ${n} проверок пройдено`);

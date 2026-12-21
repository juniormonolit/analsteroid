// Моковые данные Задачника — только для dev (?mock=1): проверка экранов без API и входа.
// Форма — строго по контракту features/tasker/types.ts.
import type { TaskerMetric, TaskerPerson, TaskerSession, TaskerStatus, TaskerTask, TaskerTasksResponse, TaskerVerdict, TrainingEnrollment } from '../../types';
import type { LogistsResponse } from '@/features/logist-kanban/engine/requests/contract';
import type { TaskerSearchExtra } from '../../search';
import { addDays, mondayOf, todayMsk } from './format';

export const MOCK_METRICS: TaskerMetric[] = [
  { id: 'cr_deal_sale', label: 'CR Сделка → Продажа', group: 'conversion', higherIsBetter: true, format: 'percent', tag: 'CR Сделка→Продажа', sortOrder: 1 },
  { id: 'cr_ppp', label: 'CR ППП', group: 'conversion', higherIsBetter: true, format: 'percent', tag: 'CR ППП', sortOrder: 2 },
  { id: 'avg_check_calc', label: 'Ср. чек (все)', group: 'check', higherIsBetter: true, format: 'money', tag: 'Ср. чек', sortOrder: 3 },
  { id: 'calls_out', label: 'Исходящие звонки', group: 'activity', higherIsBetter: true, format: 'number', tag: 'Звонки', sortOrder: 4 },
  { id: 'repeat_share', label: 'Доля повторных', group: 'repeat', higherIsBetter: true, format: 'percent', tag: 'Повторка', sortOrder: 5 },
];

const P = (id: number, name: string): TaskerPerson => ({ id, name });
const ROPS = [P(501, 'Смирнова Анна Викторовна'), P(502, 'Кузнецов Олег Петрович')];
const MANAGERS = [
  P(1101, 'Иванов Сергей Андреевич'), P(1102, 'Петрова Мария Олеговна'), P(1103, 'Сидоров Алексей Игоревич'),
  P(1104, 'Морозова Елена Сергеевна'), P(1105, 'Волков Дмитрий Николаевич'), P(1106, 'Лебедева Ольга Юрьевна'),
];
const DIRECTOR = P(400, 'Осипов Игорь Владимирович');

const at = (day: string, hm: string) => new Date(`${day}T${hm}:00+03:00`).toISOString();

function task(i: number, status: TaskerStatus, opts: { day: string; hm?: string; slot?: boolean; control?: string; verdict?: TaskerVerdict; session?: number | null }): TaskerTask {
  const m = MOCK_METRICS[i % MOCK_METRICS.length];
  const man = MANAGERS[i % MANAGERS.length];
  const rop = ROPS[i % 2];
  const base = m.format === 'percent' ? 18 : m.format === 'money' ? 64000 : 140;
  const value = Math.round(base * (0.7 + (i % 3) * 0.05) * 10) / 10;
  const deptAvg = base;
  const slotStart = opts.slot ? at(opts.day, opts.hm ?? '11:00') : null;
  // i % 6 === 3 — «старая» задача (бэкфилл 279): исполнитель = сам менеджер, «РОП» в ФИО, данных ещё нет, статус не менять.
  const legacy = i % 6 === 3 && i % 4 !== 1;
  return {
    id: 7000 + i,
    bitrixTaskId: i % 5 === 4 ? null : 310000 + i,
    bitrixUrl: i % 5 === 4 ? null : `https://example.bitrix24.ru/company/personal/user/${man.id}/tasks/task/view/${310000 + i}/`,
    syncState: i % 5 === 4 ? 'failed' : 'synced',
    syncError: i % 5 === 4 ? 'Битрикс: не задан проект Задачника' : null,
    title: `Подтянуть «${m.label}» до среднего отдела`,
    body: 'Разобрать 5 последних проигранных сделок на сессии.\nПерезвонить клиентам без КП в течение 2 дней.\nСверить скрипт презентации с эталоном отдела.',
    manager: man, rop: legacy ? { ...rop, name: `${rop.name} РОП` } : rop, director: DIRECTOR, creator: rop,
    kind: i % 4 === 1 ? 'theory' : 'practice',
    executorBitrixId: i % 4 === 1 ? '2054' : legacy ? String(man.id) : String(rop.id),
    assignee: i % 4 === 1 ? { id: 2054, name: 'Будковский Андрей' } : legacy ? man : rop,
    doneNote: status === 'done' || status === 'measuring' || status === 'result' ? 'Разобрали 6 сделок, проверили брони, перезвонили трём клиентам.' : null,
    doneAt: status === 'done' || status === 'measuring' || status === 'result' ? at(addDays(opts.day, -1), '17:00') : null,
    doneBy: null, canChangeStatus: !legacy,
    departmentName: i % 2 ? 'Отдел продаж Юг' : 'Отдел продаж Центр',
    metricId: m.id, metricLabel: m.label, metricGroup: m.group, higherIsBetter: m.higherIsBetter, format: m.format,
    period: { from: addDays(todayMsk(), -40), to: addDays(todayMsk(), -10) },
    snapshot: { value: legacy ? null : value, deptAvg, ownAvg6m: Math.round(base * 0.85 * 10) / 10, deptName: i % 2 ? 'Отдел продаж Юг' : 'Отдел продаж Центр', enoughData: i % 7 !== 6, denominator: i % 7 === 6 ? 3 : 24 },
    target: deptAvg,
    templateId: null,
    deadline: at(opts.day, '18:00'),
    durationMin: 30,
    slotStart,
    slotEnd: slotStart ? new Date(new Date(slotStart).getTime() + 30 * 60_000).toISOString() : null,
    controlDate: opts.control ?? addDays(opts.day, 7),
    status,
    bitrixStatus: null,
    closedAt: status === 'done' || status === 'measuring' || status === 'result' ? at(addDays(opts.day, -1), '17:00') : null,
    verdict: opts.verdict ?? null,
    measuredValue: opts.verdict ? Math.round(value * (opts.verdict === 'achieved' ? 1.35 : opts.verdict === 'improved' ? 1.15 : 1) * 10) / 10 : null,
    measuredAt: opts.verdict ? at(opts.control ?? opts.day, '09:00') : null,
    sessionId: opts.session ?? null,
    trainingEventId: null,
    checklist: i % 3 === 0 ? [
      { clientKey: 'c1', title: 'ООО «Строймонтаж»', crmUrl: 'https://example.bitrix24.ru/crm/company/details/1/', done: true },
      { clientKey: 'c2', title: 'ИП Кравцов А. В.', crmUrl: null, done: false },
    ] : [],
    createdAt: at(addDays(opts.day, -3), '10:00'),
  };
}

/** Скрытые поля поиска мока (как дочитывает сервер, engine/search.ts): товары, группы, адрес, телефоны клиента. */
export const MOCK_SEARCH_EXTRA: Record<number, TaskerSearchExtra> = {
  7016: { text: 'газобетон d500 бонолит\nгазобетон\nмосква, ул. ленина, 5', phones: ['9161234567'] },
  7019: { text: 'кирпич облицовочный\nкирпич\nмытищи, ул. мира, 12', phones: ['9037654321'] },
};

/** Логисты мока (фильтр вкладки «Логистика», 17.12): руководители логистики первыми, как в живом списке. */
export const MOCK_LOGISTS: LogistsResponse = { logists: [
  { bitrixId: '1999', name: 'Балацырь (мок)', role: 'head', inQueue: false },
  { bitrixId: '2001', name: 'Тимошенко (мок)', role: 'head', inQueue: false },
  { bitrixId: '2062', name: 'Ольга Логинова', role: 'logist', inQueue: false },
] };

export function mockTasks(): TaskerTasksResponse {
  const today = todayMsk();
  const mon = mondayOf(today);
  const tasks: TaskerTask[] = [
    task(0, 'new', { day: today, slot: true, hm: '11:00', session: 1 }),
    task(15, 'new', { day: today, slot: true, hm: '11:00', session: 1 }),
    task(1, 'in_progress', { day: addDays(today, -2) }),
    task(2, 'in_progress', { day: addDays(mon, 3), slot: true, hm: '15:00' }),
    task(3, 'in_progress', { day: today }),
    task(12, 'result', { day: addDays(today, -19), control: addDays(today, -5), verdict: 'improved' }),
    task(4, 'new', { day: addDays(mon, 4) }),
    task(5, 'done', { day: addDays(today, -1) }),
    task(7, 'measuring', { day: addDays(today, -14), control: today }),
    task(8, 'measuring', { day: addDays(today, -5), control: addDays(today, 9) }),
    task(9, 'result', { day: addDays(today, -20), control: addDays(today, -6), verdict: 'achieved' }),
    task(10, 'result', { day: addDays(today, -21), control: addDays(today, -7), verdict: 'no_change' }),
    task(13, 'result', { day: addDays(today, -21), control: addDays(today, -7), verdict: 'not_enough_data' }),
    task(11, 'new', { day: addDays(mon, 1), slot: true, hm: '10:00' }),
  ];
  // Задача по сделке, которую менеджер завершил в Битриксе (контроль постановщика, 02.12) — «На приёмке».
  const rv = task(16, 'review', { day: addDays(today, -1), verdict: 'deal_stuck' });
  tasks.push({
    ...rv, id: 7016, kind: 'deal', executorBitrixId: String(rv.manager.id), assignee: rv.manager, bitrixStatus: 4, canReview: true, canChangeStatus: false,
    title: 'Сделка #990100', body: '1. Прозвонить заказчиков, которые находятся в статусе «Отправил КП».\n2. Предложить по скрипту и выставить счёт.',
    dealId: 990100,
    deal: {
      dealId: 990100, title: 'Смета ЛСР 3/9 | Ленинский пр.', client: 'Ладушкина Ольга', amount: 46_200, funnel: 'Первичные', stageId: 'C1:KP',
      stage: 'Отправил КП и позвонил (КП)', stageType: 'called', stageSince: null, stageSinceSource: null, daysInStage: 14, soldAt: null, lostAt: null,
      managerId: rv.manager.id, managerName: rv.manager.name, url: 'https://example.bitrix24.ru/crm/deal/details/1/', at: rv.createdAt,
    },
  });
  // «Практика» с контролем (собрание 03.12): исполнитель сдал — «Ждёт контроля»; срок переносили на +8 раб. дней.
  const pr = task(18, 'review', { day: addDays(today, -1) });
  tasks.push({
    ...pr, id: 7018, creator: DIRECTOR, bitrixStatus: 4, taskControl: true, canReview: true, canChangeStatus: false,
    doneNote: 'Разобрали 6 сделок в статусе «КП отправлено»: по 4 нет повторного звонка. Договорились — звонок в течение 2 дней после КП.',
    doneAt: at(addDays(today, -1), '16:40'), doneBy: pr.assignee?.name ?? null,
    deadlineInitial: at(addDays(today, -12), '19:00'), postponedWorkDays: 8,
  });
  // «На доработку» (07.12): РОП вернул задачу по сделке с комментарием; менеджер-исполнитель сдаёт заново.
  const rw = task(20, 'in_progress', { day: today });
  tasks.push({
    ...rw, id: 7019, kind: 'deal', executorBitrixId: String(rw.manager.id), assignee: rw.manager, bitrixStatus: 2, taskControl: true,
    canChangeStatus: true, canReview: false, submitsForReview: true,
    title: 'Сделка #990200', dealId: 990200, deal: null,
    returnedAt: at(today, '10:15'), returnedBy: rw.rop?.name ?? 'РОП', returnComment: 'Счёт не выставлен — выставить и приложить в сделку, потом сдавай.',
  });
  // Общий канбан (ТЗ 08.12, этап 2): «новое», заметка, сделка «сейчас» с «делом на», «мои».
  const soon = new Date(Date.now() + 26 * 3_600_000).toISOString();
  for (const t of tasks) {
    if (t.id === 7016) {
      t.fresh = { kinds: ['control'], since: at(addDays(today, -2), '09:00') };
      t.note = { text: 'Клиент ждёт пересчёт сметы — не закрывать до ответа.', author: 'Павленко А.', at: at(today, '09:30') };
      t.dealLive = { amount: 52_800, stage: 'Счёт выставлен', closed: null, nextActivity: { at: soon, type: 'Звонок', name: 'Перезвонить по смете' }, contactId: 1, companyId: null };
      t.mine = true;
    }
    if (t.id === 7019) {
      t.fresh = { kinds: ['returned'], since: at(addDays(today, -1), '18:00') };
      t.dealLive = { amount: 318_000, stage: 'Озвучил предложение', closed: null, nextActivity: null, contactId: null, companyId: 2 };
    }
    if (t.id === 7018 || t.status === 'new') t.mine = t.id % 2 === 0;
    // «ждёт контроля · N» (собрание 10.12, п.2).
    if (t.status === 'review') t.reviewSince = t.id === 7016 ? new Date(Date.now() - 5 * 3_600_000).toISOString() : at(addDays(today, -2), '12:00');
    if (t.status === 'new' && t.id % 3 === 0) t.fresh = { kinds: ['task'], since: t.createdAt };
  }
  // Вкладки «на ком задача» (17.12): часть задач — РОПам и логистам, чтобы вкладки было видно в моке.
  // У логистических исполнитель — логист из MOCK_LOGISTS (фильтр «Все логисты», TaskerFilters).
  let lg = 0;
  tasks.forEach((t, i) => {
    t.group = i % 5 === 3 ? 'logistics' : i % 5 === 4 ? 'rops' : 'managers';
    if (t.group === 'logistics') {
      const l = MOCK_LOGISTS.logists[lg++ % 2];
      t.kind = 'deal'; t.assignee = { id: Number(l.bitrixId), name: l.name }; t.executorBitrixId = l.bitrixId;
    }
  });
  // «Задача РОПу» (331): на РОПе, без менеджера и замера; цифры отдела при постановке.
  {
    const base = task(20, 'in_progress', { day: addDays(today, 1) });
    tasks.push({
      ...base, id: 7100, kind: 'rop', group: 'rops', manager: ROPS[1], rop: ROPS[1], assignee: ROPS[1], director: null,
      metricId: 'cr_deal_sale', title: 'Задача РОПу: CR Сделка → Продажа — Разобрать просадку конверсии в отделе',
      body: 'Разобрать просадку конверсии в отделе: у кого упала и почему. Провести разборы и прислать план до пятницы.',
      snapshot: { value: 14.2, deptAvg: 14.2, ownAvg6m: null, deptName: 'ОП-2', enoughData: true }, target: null, taskControl: true, slotStart: null, sessionId: null,
    });
  }
  // «Задача по товару» (встреча 17.12): на логисте, тема — товарная группа, цифры из строки отчёта в описании.
  {
    const base = task(21, 'new', { day: addDays(today, 1) });
    const lg = { id: 1999, name: 'Балацырь (мок)' };
    tasks.push({
      ...base, id: 7101, kind: 'rop', group: 'logistics', manager: lg, rop: lg, assignee: lg, executorBitrixId: '1999', director: null,
      metricId: 'pg_7_amount', metricLabel: 'Газобетон', metricGroup: 'product', format: 'money',
      title: 'Задача по товару: Газобетон — Проверить цены и наличие',
      body: 'По товарной группе (цифры ниже) проверить цены у поставщиков и конкурентов, наличие и сроки поставки.',
      snapshot: { value: null, deptAvg: null, ownAvg6m: null, deptName: null, enoughData: false }, target: null, taskControl: true, slotStart: null, sessionId: null,
    });
    // Случай Попова 21.12: «Задача РОПу» сдана РОПом (Битрикс 4) и ждёт приёмки постановщика — кнопки на карточке.
    const rp = { id: 1988, name: 'Новиков Дмитрий (мок)' };
    tasks.push({
      ...base, id: 7102, kind: 'rop', group: 'rops', manager: rp, rop: rp, assignee: rp, executorBitrixId: '1988', director: null, creator: DIRECTOR,
      metricId: 'rop', metricLabel: 'Задача РОПу', format: 'number',
      title: 'Задача РОПу — Разобрать просадку конверсии', body: 'Разобрать просадку конверсии отдела и прислать план.',
      snapshot: { value: null, deptAvg: null, ownAvg6m: null, deptName: null, enoughData: false }, target: null, slotStart: null, sessionId: null,
      status: 'review', bitrixStatus: 4, taskControl: true, canReview: true, canChangeStatus: false, reviewSince: new Date(Date.now() - 5 * 3600_000).toISOString(),
    });
    // Та же задача РОПу глазами постановщика (Попов 21.12): в работе у РОПа — без «Завершить»; закрыта в Битриксе без отчёта —
    // без «Написать отчёт» (пишет исполнитель), но с «На доработку».
    const rop7102 = tasks[tasks.length - 1];
    tasks.push({ ...rop7102, id: 7103, title: 'Задача РОПу — План по повторным', status: 'in_progress', bitrixStatus: 3, reviewSince: null });
    tasks.push({ ...rop7102, id: 7104, title: 'Задача РОПу — Сверка планов', status: 'done', bitrixStatus: 5, reviewSince: null,
      closedAt: new Date(Date.now() - 26 * 3600_000).toISOString(), noReport: true, canReport: false });
  }
  // ?mock=1&dense=1 — как на проде 24.11: 17 задач в «Новая», длинные ФИО, исполнители с ролями, задачи по сделке.
  if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('dense')) {
    const keep = tasks.filter(t => t.status === 'new');
    tasks.length = 0;
    tasks.push(...keep, ...denseTasks(today));
  }
  const s1 = tasks.filter(t => t.sessionId === 1);
  const sessions: TaskerSession[] = [{
    id: 1, rop: ROPS[0], metricId: s1[0].metricId, metricLabel: s1[0].metricLabel,
    slotStart: at(today, '11:00'), durationMin: 30 + 15 * (s1.length - 1), calendarEventId: null,
    taskIds: s1.map(t => t.id), managers: s1.map(t => t.manager),
  }];
  const trainings: TrainingEnrollment[] = [
    { eventId: 31, title: 'Работа с возражениями «дорого»', startsAt: at(addDays(mon, 2), '14:00'), durationMin: 90, place: 'Переговорная 3', trainer: P(900, 'Будковский Павел'), manager: MANAGERS[1] },
    { eventId: 32, title: 'Скрипт повторной продажи', startsAt: at(today, '16:00'), durationMin: 60, place: 'Zoom', trainer: P(900, 'Будковский Павел'), manager: MANAGERS[0] },
  ];
  return { tasks, sessions, trainings };
}

const LONG_MANAGERS = [
  P(2201, 'Анастасия Фахретдинова'), P(2202, 'Константин Константинопольский'), P(2203, 'Шевкунова Екатерина Александровна'),
  P(2204, 'Лебединская-Орлова Виктория'), P(2205, 'Генкаревский Ростислав Вячеславович'), P(2206, 'Девришбеков Тимур'),
  P(2207, 'Архипов-Дмитриевский Святослав'),
];
const LONG_ROPS = [P(601, 'Александра Павленко'), P(602, 'Наталья Зарубина-Ковалевская'), P(2054, 'Андрей Будковский')];

/** Плотный набор для приёмки карточек (не на проде — только dev-мок). */
function denseTasks(today: string): TaskerTask[] {
  const res: TaskerTask[] = [];
  for (let k = 0; k < 13; k++) {
    const base = task(20 + k, 'new', { day: addDays(today, (k % 5) + 1), slot: k % 3 === 0, hm: k % 2 ? '14:30' : '10:00' });
    const man = LONG_MANAGERS[k % LONG_MANAGERS.length];
    const ex = k % 4 === 3 ? man : LONG_ROPS[k % 3];
    const kind: TaskerTask['kind'] = k % 5 === 4 ? 'deal' : ex.id === 2054 ? 'theory' : 'practice';
    const t: TaskerTask = {
      ...base, id: 8000 + k, manager: man, rop: LONG_ROPS[k % 2], creator: LONG_ROPS[(k + 1) % 2], assignee: ex, executorBitrixId: String(ex.id), kind,
      current: k % 3 === 1 ? { value: (base.snapshot.value ?? 10) * (k % 2 ? 1.12 : 0.9), enoughData: true, denominator: 20, from: today, to: today, at: new Date().toISOString() } : null,
    };
    if (kind === 'deal') {
      t.dealId = 990000 + k;
      t.deal = {
        dealId: 990000 + k, title: 'Газобетон D500 и облицовочный кирпич на коттедж в Новой Москве, доставка двумя машинами с разгрузкой', client: 'ООО «СтройИнвестГрупп»',
        amount: 1_250_000, funnel: 'Первичные', stageId: 'C1:PREP', stage: 'Озвучил предложение', stageType: 'called', stageSince: null, stageSinceSource: null,
        daysInStage: 9, soldAt: null, lostAt: null, managerId: man.id, managerName: man.name, url: 'https://example.bitrix24.ru/crm/deal/details/1/', at: new Date().toISOString(),
      };
    }
    res.push(t);
  }
  return res;
}

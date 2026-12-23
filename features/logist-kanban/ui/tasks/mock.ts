// Мок API канбана логистов v2 для превью вёрстки без входа, БД и Битрикса — ТОЛЬКО dev-сборка (?mock=1, см.
// /bx/deal-requests и страницы, которые его включают). Подменяет window.fetch для /api/logist-kanban/v2/* и шаблонов;
// данные — по контракту engine/tasks/contract.ts. Действия ничего не отправляют, только меняют мок в памяти;
// первый «Ответить результатом» отдаёт 409 no_token (проверить плашку «откройте Монолитику из Битрикса»), второй проходит.
import type {
  BxTaskStatus, LogistBoardResponse, LogistCan, LogistChatMessage, LogistDealResponse, LogistMyResponse, LogistTask,
  LogistTaskAction, LogistTaskDetailsResponse, LogistViewer,
} from '../../engine/tasks/contract';
import { LOGIST_BOARD_COLUMNS, LOGIST_COLUMNS, LOGIST_DEAL_COLUMNS } from '../../engine/tasks/contract';
import { boardColumnOf } from '../../engine/tasks/mapper';
import { matchLogistQuery } from '../../engine/tasks/search';
import { parseTaskDescription, productRows, setCompetitorPrices } from '../../engine/tasks/description';
import type { LogistSuppliersResponse, SupPosition, SupPurchase, SupplierSettingsResponse } from '../../engine/suppliers/contract';
import type {
  AnswerMargins, AnswerNomenclature, AnswerOpenResponse, AnswerProduction, AnswerSendResponse, AnswerStatusResponse,
} from '../../engine/answer/contract';

// Описание как его пишет БП (BB, таблицы товаров и услуг) — разбор тот же, что на сервере (engine/tasks/description.ts).
let MOCK_DESC = `[B]Менеджер:[/B] [URL=${'https://td.monolit-crm.ru'}/company/personal/user/1/]Иван Гаврилов[/URL]
[B]Населенный пункт:[/B] 143500, Московская обл, г Истра
[B]Форма оплаты:[/B] Безнал с НДС
[B]Дата поставки материала:[/B] 12.12.2026

[B]Продукция из товаров:[/B]
[TABLE][TR][TD][B]Товар[/B][/TD][TD][B]Кол-во[/B][/TD][TD][B]Наша цена[/B][/TD][TD][B]Сумма[/B][/TD][TD][B]Цена конкурента[/B][/TD][/TR][TR][TD]Газобетон D500 600×300×200 Бонолит[/TD][TD]24 м3[/TD][TD]5 900 руб[/TD][TD]141 600.00 руб[/TD][TD]5400[/TD][/TR][TR][TD]Клей для газобетона зимний 25 кг[/TD][TD]30 меш[/TD][TD]390 руб[/TD][TD]11 700.00 руб[/TD][TD]не указана[/TD][/TR][/TABLE]

[B]Доставка и услуги:[/B]
[TABLE][TR][TD][B]Наименование[/B][/TD][TD][B]Кол-во[/B][/TD][TD][B]Цена[/B][/TD][/TR][TR][TD]Доставка манипулятором с разгрузкой[/TD][TD]1 шт[/TD][TD]не указана[/TD][/TR][/TABLE]

[B]Комментарий:[/B] клиент сравнивает с конкурентом, у него 5 400 ₽/м3

[B]Общая сумма по всем товарам:[/B] 153 300.00 руб`;
let MOCK_FIELDS = parseTaskDescription(MOCK_DESC);

// «Поставщики и закупки» — вымышленные поставщики и контакты (форма ответа — engine/suppliers/contract.ts).
const MOCK_CONTACT = { name: 'Отдел продаж', phone: '+7 900 000-00-00', email: 'sales@example.ru' };
const MOCK_C2 = { name: null, phone: '+7 900 111-11-11', email: null };
// Варианты закупки (basket.ts): у «Тест-Газобетона» есть всё, у «Пример Стройснаба» первые 4 заметно дешевле, сетку
// перемычку дешевле всех продаёт «ИП Перемычка» (сборка из 3 дешевле по товарам, но заезд съедает экономию), у «Запаса» тоже
// есть всё, но дороже (вкладка «Другой поставщик»), в СПб газобетон ещё дешевле («Все регионы»).
const pu = (productId: number, supplierId: number, supplier: string, lastPrice: number, lastDate: string, o: Partial<SupPurchase> = {}): SupPurchase => ({
  productId, supplierId, supplier, inn: `77000000${supplierId}`, region: 'МСК', sameRegion: true, lastPrice, lastDate,
  avgPrice: Math.round(lastPrice * 0.97), docs: 3 + supplierId * 4, qty: 120, contact: supplierId === 1 ? MOCK_CONTACT : supplierId === 2 ? MOCK_C2 : null, ...o,
});
const A = 'ООО «Тест-Газобетон»';
const B = 'ООО «Пример Стройснаб» (очень длинное название поставщика для проверки переноса)';
const D = 'ООО «Запас»';
let mockTripCost = 5000;
const exact = (id: number, name: string, qtyText: string, unit: string, purchases: SupPurchase[], quotes: SupPosition['quotes'] = []): SupPosition => ({
  name, source: 'task', kind: 'product', qtyText, match: 'exact', products: [{ id, name, unit }], morePurchases: 0, purchases, quotes,
});
const MOCK_SUPPLIERS = (): LogistSuppliersResponse => ({
  available: true, region: 'МСК', loadedAt: new Date().toISOString(), builtAt: '10.12.2026', tripCost: mockTripCost,
  positions: [
    exact(1, 'Газобетон D500 600×300×200 Бонолит', '24 м3', 'м3', [
      pu(1, 1, A, 5150, '2026-11-28'), pu(1, 2, B, 4700, '2026-10-02'), pu(1, 6, D, 5300, '2026-11-02'),
      pu(1, 3, 'ООО «Север-Блок»', 4390, '2026-12-05', { region: 'СПб', sameRegion: false, inn: '7800000003' }),
    ], [
      { id: 1, productId: 1, supplier: A, inn: '770000001', region: 'МСК', sameRegion: true, date: '2026-12-08', price: 5100, cash: false, taskId: 186700, taskUrl: `${'https://td.monolit-crm.ru'}/company/personal/user/0/tasks/task/view/186700/`, employee: 'Анна Петрова', contact: MOCK_CONTACT },
    ]),
    exact(2, 'Перемычка армированная 1500 мм', '12 шт', 'шт', [pu(2, 1, A, 2400, '2026-11-11'), pu(2, 2, B, 2100, '2026-11-20'), pu(2, 4, 'ИП Перемычка', 1900, '2026-12-03', { inn: null }), pu(2, 6, D, 2450, '2026-11-02')]),
    exact(3, 'Клей для газобетона зимний 25 кг', '30 меш', 'шт', [pu(3, 1, A, 385.5, '2026-11-11'), pu(3, 2, B, 360, '2026-06-01'), pu(3, 6, D, 395, '2026-11-02')]),
    exact(4, 'Арматура А500С 12 мм', '0,5 т', 'т', [pu(4, 1, A, 68000, '2026-12-01'), pu(4, 2, B, 62000, '2026-12-10'), pu(4, 6, D, 69000, '2026-11-02')]),
    exact(5, 'Сетка кладочная 50×50 2 м', '40 шт', 'шт', [pu(5, 1, A, 210, '2026-12-01'), pu(5, 6, D, 220, '2026-11-02')]),
    {
      name: 'Утеплитель базальтовый 100 мм', source: 'deal', kind: 'product', qtyText: '8 уп', match: 'similar',
      products: [{ id: 6, name: 'Утеплитель базальтовый Тестолайт 100 мм', unit: 'уп', score: 0.71 }, { id: 7, name: 'Утеплитель минвата 50 мм', unit: 'уп', score: 0.6 }], morePurchases: 0,
      purchases: [
        pu(6, 1, A, 1385.5, '2026-11-11'),
        pu(7, 5, 'ИП Пример', 41.5, '2025-06-01', { region: 'КРД', sameRegion: false, inn: null }),
      ],
      quotes: [],
    },
    { name: 'Доставка манипулятором с разгрузкой', source: 'task', kind: 'service', qtyText: '1 шт', match: 'none', products: [], purchases: [], quotes: [], morePurchases: 0 },
  ],
});

const H = 3600_000;
const ago = (h: number) => new Date(Date.now() - h * H).toISOString();
const PORTAL = 'https://td.monolit-crm.ru';
const MGR = { id: '1', name: 'Иван Гаврилов' };
const LOG = { id: '2', name: 'Анна Петрова' };
const LOG2 = { id: '3', name: 'Олег Смирнов' };

/** Кто смотрит: ?as=manager — менеджер (постановщик), иначе — логист-руководитель. */
const asManager = () => typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('as') === 'manager';
const viewer = (): LogistViewer => (asManager()
  ? { bitrixId: MGR.id, isLogist: false, isLogistLead: false, all: false }
  : { bitrixId: LOG.id, isLogist: true, isLogistLead: true, all: false });

const COL = (s: BxTaskStatus) => (LOGIST_COLUMNS.find(c => (c.statuses as readonly number[]).includes(s))?.key ?? 'new');

function canFor(t: Pick<LogistTask, 'bxStatus' | 'logist' | 'manager'>): LogistCan {
  const me = viewer().bitrixId;
  const mine = t.logist?.id === me;
  const workable = [1, 2, 3, 6].includes(t.bxStatus);
  const creator = t.manager?.id === me;
  const lead = viewer().isLogistLead;
  return {
    take: !mine && workable && viewer().isLogist, message: true, answer: mine && workable, ask: mine && workable,
    return: creator && t.bxStatus === 4, accept: creator && t.bxStatus === 4, competitor: creator && t.bxStatus !== 5 && t.bxStatus !== 7, reassign: lead && t.bxStatus !== 5 && t.bxStatus !== 7,
  };
}

let seq = 0;
function mk(o: Partial<LogistTask> & { id: number; bxStatus: BxTaskStatus; titleRaw: string; group: string; volume: string | null; address: string | null }): LogistTask {
  const { titleRaw, group, volume, address, ...rest } = o;
  const t: LogistTask = {
    url: `${PORTAL}/workgroups/group/101/tasks/task/view/${o.id}/`,
    section: 'request', requestKind: o.id % 2 ? 'supply' : 'cheaper', goodsSum: 153_300,
    project: { id: 101 + (seq++ % 3), name: ['мск_Газобетон, кирпич и прочие стеновые', 'Кирпич', 'мск_Кровля, забор и фасад'][seq % 3], region: 'МСК' },
    title: { raw: titleRaw, productGroup: group, volume, address, pickup: /^париж/i.test(address ?? ''), free: false },
    deal: { id: 50_000 + o.id % 1000, url: `${PORTAL}/crm/deal/details/${50_000 + o.id % 1000}/`, title: 'ООО «СтройДом Истра»', amount: 486_300, stageName: 'Сделал запрос снабженцу', outcome: null, outcomeAt: null },
    client: 'ООО «СтройДом Истра»', manager: MGR, logist: LOG, auditors: [], accomplices: [],
    column: COL(o.bxStatus), taskControl: true,
    deadlineAt: ago(-6), overdue: false, createdAt: ago(30), changedAt: ago(1), closedAt: null, activityAt: ago(1),
    cycles: { n: 1, returns: 0, firstAnswerAt: null, lastAnswerAt: null },
    waitingManager: false, result: null, source: 'live',
    can: { take: false, message: true, answer: false, ask: false, return: false, accept: false, competitor: false, reassign: false },
    ...rest,
  };
  return t;
}

const tasks: LogistTask[] = [
  mk({ id: 190001, bxStatus: 2, titleRaw: 'Газобетон | 24 м3 | Московская обл., г. Истра, ул. Первомайская, 12…', group: 'Газобетон', volume: '24 м3', address: 'Московская обл., г. Истра, ул. Первомайская, 12…', createdAt: ago(2) }),
  mk({ id: 190002, bxStatus: 3, titleRaw: 'Кирпич облицовочный | 3 000 шт | Париж, самовывоз', group: 'Кирпич облицовочный', volume: '3 000 шт', address: 'Париж, самовывоз', waitingManager: true, deadlineAt: ago(3), overdue: true, createdAt: ago(28) }),
  mk({ id: 190003, bxStatus: 3, titleRaw: 'Металлочерепица | 420 м2 | Солнечногорск, СНТ Ромашка, уч. 44…', group: 'Металлочерепица', volume: '420 м2', address: 'Солнечногорск, СНТ Ромашка, уч. 44…', logist: LOG2, cycles: { n: 2, returns: 1, firstAnswerAt: ago(20), lastAnswerAt: ago(20) } }),
  mk({ id: 190004, bxStatus: 4, titleRaw: 'Газобетон | Не назвал объём | Дмитров…', group: 'Газобетон', volume: 'Не назвал объём', address: 'Дмитров…', cycles: { n: 1, returns: 0, firstAnswerAt: ago(3), lastAnswerAt: ago(3) }, result: { text: 'D500 Бонолит — 5 600 ₽/м3, доставка 2 машины 48 000 ₽, срок — 2 дня.', at: ago(3), authorId: LOG.id } }),
  mk({ id: 190005, bxStatus: 5, titleRaw: 'Нужна цена на плитку тротуарную, клиент торгуется', group: null as unknown as string, volume: null, address: null, closedAt: ago(40), createdAt: ago(70) }),
];
tasks[4].title = { raw: tasks[4].title.raw, productGroup: null, volume: null, address: null, pickup: false, free: true };
tasks[4].deal = { ...tasks[4].deal!, outcome: 'sold', outcomeAt: ago(30) };

// Колонки вне запросов (17.12): свои, дебиторка, коррекция — вымышленные, как на доске Битрикса.
const BOSS = { id: '6', name: 'Павел Авдейчик' };
const ACC = { id: '7', name: 'Диана Лобанова' };
const COR = { id: '8', name: 'Яна Бледных' };
const extra = (id: number, section: LogistTask['section'], title: string, project: { id: number; name: string }, manager: typeof MGR, logist: typeof LOG, created: number, deadline: number, bxStatus: BxTaskStatus = 2): LogistTask => ({
  ...mk({ id, bxStatus, titleRaw: title, group: '', volume: null, address: null }),
  section, requestKind: null, goodsSum: null, url: `${PORTAL}/company/personal/user/0/tasks/task/view/${id}/`,
  project: { ...project, region: null }, title: { raw: title, productGroup: null, volume: null, address: null, pickup: false, free: true },
  deal: null, client: null, manager, logist, createdAt: ago(created), deadlineAt: ago(deadline), overdue: deadline > 0,
});
tasks.push(
  extra(180796, 'own', 'Холодный обзвон', { id: 0, name: 'Без проекта' }, BOSS, LOG, 24 * 24, 24 * 7),
  extra(164330, 'own', 'Разобрать «правки логиста»', { id: 0, name: 'Без проекта' }, COR, LOG, 24 * 70, 24 * 58),
  extra(170001, 'debt', 'ООО «Пример-ЖБИ» (5000000000), долг 19 400,00 руб', { id: 38, name: 'Поставщики ДЕБИТОРКА' }, ACC, LOG, 24 * 160, 24 * 155, 3),
  extra(170002, 'correction', 'Коррекция заявки - № 57692', { id: 49, name: 'Коррекция заявок' }, LOG, COR, 24 * 185, 24 * 184, 4),
  extra(170003, 'correction', 'Коррекция заявки - № 56803', { id: 49, name: 'Коррекция заявок' }, LOG, COR, 24 * 156, 24 * 155, 4),
);

const chats: Record<number, LogistChatMessage[]> = {};
const chatOf = (t: LogistTask): LogistChatMessage[] => (chats[t.id] ??= [
  { id: t.id * 10 + 1, authorId: '0', author: null, at: ago(30), text: 'Задача создана бизнес-процессом', bb: 'Задача создана бизнес-процессом', system: true, isResult: false },
  { id: t.id * 10 + 2, authorId: MGR.id, author: MGR.name, at: ago(29), text: 'Клиент просит доставку до 10 утра, разгрузка манипулятором.', bb: 'Клиент просит доставку до 10 утра, разгрузка манипулятором.', system: false, isResult: false },
  ...(t.waitingManager ? [{ id: t.id * 10 + 3, authorId: LOG.id, author: LOG.name, at: ago(2), text: 'Иван, уточните точный адрес — вплоть до дома или координаты.', bb: '[USER=1]Иван[/USER], уточните точный адрес — вплоть до дома или координаты.', system: false, isResult: false }] : []),
  ...(t.result ? [
    { id: t.id * 10 + 4, authorId: LOG.id, author: LOG.name, at: t.result.at!, text: t.result.text, bb: t.result.text, system: false, isResult: true, files: [{ id: '777', name: 'Расчёт доставки.pdf', url: '#' }] },
    { id: t.id * 10 + 5, authorId: '0', author: null, at: t.result.at!, text: 'Анна Петрова отметил сообщение как результат', bb: '', system: true, isResult: false },
  ] : []),
]);

const withCan = (t: LogistTask): LogistTask => {
  const can = canFor(t);
  return { ...t, column: COL(t.bxStatus), can: t.section === 'request' ? can : { ...can, take: false, reassign: false } };
};

function board(url: URL): LogistBoardResponse {
  const view = url.searchParams.get('view') === 'deals' ? 'deals' : 'board';
  // Тот же поиск, что на сервере (engine/tasks/search.ts).
  const q = url.searchParams.get('q') ?? '';
  const list = tasks.map(withCan).filter(t => matchLogistQuery(t, q));
  const columns = view === 'board'
    ? LOGIST_BOARD_COLUMNS.map(c => { const ts = list.filter(t => boardColumnOf(t) === c.key); return { key: c.key, title: c.title, count: ts.length, tasks: ts }; })
    : LOGIST_DEAL_COLUMNS.map(c => { const ts = list.filter(t => t.section === 'request' && t.deal?.outcome === c.key); return { key: c.key, title: c.title, count: ts.length, tasks: ts }; });
  return {
    view, columns, filters: { from: ago(24 * 7).slice(0, 10), to: ago(0).slice(0, 10) },
    metrics: { created: 3, reopened: 1, takeHours: 0.4, takeN: 3, answerHours: 2.6, answerN: 2, doneHours: 7.2, doneN: 1, salesSum: 486_300, salesDeals: 1 },
    sections: { own: [{ id: 0, name: 'Без проекта', region: null }], debt: [{ id: 38, name: 'Поставщики ДЕБИТОРКА', region: null }], couriers: [{ id: 39, name: 'Курьеры МСК', region: null }], correction: [{ id: 49, name: 'Коррекция заявок', region: null }] },
    options: { projects: [{ id: 101, name: 'мск_Газобетон, кирпич и прочие стеновые', region: 'МСК' }, { id: 102, name: 'Кирпич', region: 'МСК' }, { id: 38, name: 'Поставщики ДЕБИТОРКА', region: null, section: 'debt' }], logists: [LOG, LOG2], managers: [MGR] },
    viewer: viewer(), snapshotAt: ago(0.03), stale: false,
  } satisfies LogistBoardResponse;
}

let answerTries = 0;
function act(id: number, a: LogistTaskAction): { status: number; body: unknown } {
  const t = tasks.find(x => x.id === id);
  if (!t) return { status: 404, body: { error: 'Задача не найдена', code: 'not_found' } };
  const me = viewer().bitrixId!;
  const push = (text: string, isResult = false) => chatOf(t).push({ id: Date.now(), authorId: me, author: me === MGR.id ? MGR.name : LOG.name, at: new Date().toISOString(), text, bb: text, system: false, isResult });
  switch (a.type) {
    case 'take': t.logist = me === LOG.id ? LOG : LOG2; t.bxStatus = 3; break;
    case 'message': case 'ask': push(a.text ?? ''); break;
    case 'answer':
      if (answerTries++ === 0) return { status: 409, body: { error: 'Ответ-результат пишется только от вашего имени, а Битрикс сейчас не дал вашего входа. Откройте Монолитику из Битрикса (левое меню портала) и повторите — ответ не отправлен.', code: 'no_token' } };
      push(a.text, true); t.result = { text: a.text, at: new Date().toISOString(), authorId: me }; t.bxStatus = 4; break;
    case 'accept': t.bxStatus = 5; t.closedAt = new Date().toISOString(); if (a.text) push(a.text); break;
    case 'return': t.bxStatus = 3; t.cycles = { ...t.cycles, n: t.cycles.n + 1, returns: (t.cycles.returns ?? 0) + 1 }; if (a.text) push(a.text); break;
    case 'competitor': {
      const next = setCompetitorPrices(MOCK_DESC, a.prices);
      if (!next) return { status: 409, body: { error: 'Таблица товаров изменилась', code: 'invalid' } };
      MOCK_DESC = next; MOCK_FIELDS = parseTaskDescription(next); push('Цена конкурента обновлена'); break;
    }
    case 'reassign': t.logist = [LOG, LOG2].find(l => l.id === a.logistId) ?? t.logist; break;
  }
  return { status: 200, body: { ok: true, task: withCan(t) } };
}

const TEMPLATES = [
  { id: 1, scope: 'shared', kind: 'question', name: 'Нужен точный адрес', body: '{manager_name}, по сделке {deal_id} нужен точный адрес доставки — вплоть до дома или координаты.', groupIds: [], active: true, sort: 1 },
  { id: 2, scope: 'shared', kind: 'result', name: 'Расчёт готов', body: '{manager_name}, расчёт по сделке {deal_id} ({product_group}, {volume}):\nЦена: …\nДоставка: …\nСрок: …', groupIds: [], active: true, sort: 2 },
  { id: 3, scope: 'personal', kind: 'result', name: 'Мой: самовывоз', body: '{manager_name}, {product_group} — самовывоз со склада, цена …', groupIds: [], active: true, sort: 3 },
];

// ── форма «Ответить на запрос» (engine/answer/contract.ts) ─────────────────────────────────────────────────
// Режим проверки (dryRun) — как на проде сейчас; ?answerLive=1 — «настоящая» отправка (черновик формы чистится).
// Маржа отдаётся с задержкой 2 с — видно «Загружаю справочники…» и что цена менеджера не считается по резервной матрице.
const NOM = (name: string, id: string, category: string, measure: string): AnswerNomenclature => ({ bitrix_id: id, name, category, measure });
const MOCK_NOMS: AnswerNomenclature[] = [
  NOM('Газобетон D500 600×300×200 Бонолит', '1001', 'Газобетон', 'м3'),
  NOM('Газобетон D400 600×300×200 Бонолит', '1002', 'Газобетон', 'м3'),
  NOM('Клей для газобетона зимний Тестолит 25 кг', '2001', 'Клей', 'шт'),
  NOM('Клей для газобетона летний Тестолит 25 кг', '2002', 'Клей', 'шт'),
  NOM('Доставка манипулятором', '3001', 'Услуги', 'рейс'),
];
const MOCK_PRODUCTIONS: AnswerProduction[] = [
  { production: 'Тест-Газобетон', inn: '7700000001', kpp: null }, { production: 'Пример Стройснаб', inn: '7700000002', kpp: null },
  { production: 'Север-Блок', inn: '7800000003', kpp: null },
];
const MOCK_MARGINS: AnswerMargins = {
  region: [{ payment_type: 'cash', region: 'МСК', nal: 1.18, unnal: 1.25 }, { payment_type: 'nonCash', region: 'МСК', nal: 1.15, unnal: 1.2 }],
  priceList: [], category: [], production: [{ payment_type: 'nonCash', production: 'Тест-Газобетон', nal: 1.12, unnal: 1.16 }], priceListIndex: {},
};
function mockAnswer(id: number, sub: string, url: URL, init: RequestInit | undefined, json: (b: unknown, s?: number) => Promise<Response>) {
  const dryRun = new URLSearchParams(window.location.search).get('answerLive') !== '1';
  if (sub === '/status') return json({ formEnabled: true } satisfies AnswerStatusResponse);
  if (sub === '/dict' && init?.method === 'POST') {
    const items = (JSON.parse(String(init.body ?? '{}')).items ?? []) as { name: string }[];
    return json({ items: items.map(i => ({ name: i.name, category: MOCK_NOMS.find(n => n.name === i.name)?.category ?? null, calculator: null })) });
  }
  if (sub === '/dict') {
    const kind = url.searchParams.get('kind');
    if (kind === 'productions') return json({ items: MOCK_PRODUCTIONS });
    if (kind === 'units') return json({ items: ['м3', 'шт', 'меш', 'рейс', 'м2', 'т'] });
    if (kind === 'margins') return new Promise<Response>(res => setTimeout(() => res(new Response(JSON.stringify({ margins: MOCK_MARGINS }), { headers: { 'Content-Type': 'application/json' } })), 2000));
    const q = (url.searchParams.get('query') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    return json({ items: MOCK_NOMS.filter(n => q.every(w => n.name.toLowerCase().includes(w.slice(0, 5)))) });
  }
  if (init?.method === 'POST') {
    const steps = (['task_comment', 'deal_comment', 'deal_rows', 'activity', 'logisti'] as const).map(key => ({ key, status: 'ok' as const, detail: null }));
    const body = JSON.parse(String(init.body ?? '{}')) as { text?: string | null };
    return json({ ok: true, steps, viaWebhook: false, dryRun, text: body.text ?? '', ...(dryRun ? { calls: [{ target: 'bitrix', method: 'task.commentitem.add', params: { TASKID: id } }] } : {}) } satisfies AnswerSendResponse);
  }
  const t = tasks.find(x => x.id === id);
  return json({
    taskId: id, dealId: t?.deal?.id ?? 50_001, dealUrl: t?.deal?.url ?? '#', taskStatus: '3', taskCreatedAt: t?.createdAt ?? null,
    responsible: LOG, creator: MGR, sender: { id: LOG.id, name: LOG.name, source: 'bitrix', note: null },
    region: 'МСК', regionSource: 'service', paymentForm: 'Безнал', competitorPrice: '5 400 ₽/м3', comment: 'клиент сравнивает с конкурентом',
    items: [
      { name: 'Газобетон D500 600×300×200 Бонолит', qty: 650.88, unit: 'м3', price: 5900, productId: null, competitorPrice: 5400,
        suggestion: { nomenclature: MOCK_NOMS[0], category: 'Газобетон', calculator: null, by: 'name' }, unitSuggested: 'м3' },
      { name: 'Клей для газобетона зимний 25 кг', qty: 30, unit: 'меш', price: 390, productId: null, suggestion: null, candidates: [MOCK_NOMS[2], MOCK_NOMS[3]], unitSuggested: 'меш' },
      { name: 'Доставка манипулятором с разгрузкой', qty: null, unit: null, price: null, productId: null, suggestion: null, candidates: [], unitSuggested: null },
    ],
    itemsSource: 'description',
    dealRows: [
      { productId: 11, name: 'Газобетон D500 600х300х200 Бонолит', quantity: 24, measure: 'м3', price: 5900 },
      { productId: 12, name: 'Клей для газобетона зимний 25 кг', quantity: 30, measure: 'меш', price: 390 },
    ],
    asUser: true, sendEnabled: true, sendBlockedReason: null, dryRun, lastAnsweredAt: null, repeatWindowSec: 600,
  } satisfies AnswerOpenResponse);
}

export function installLogistV2Mock() {
  const w = window as unknown as { __logistV2Mock?: boolean };
  if (w.__logistV2Mock) return;
  w.__logistV2Mock = true;
  const orig = window.fetch.bind(window);
  const json = (body: unknown, status = 200) => new Promise<Response>(res => setTimeout(() => res(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })), 250));
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.origin);
    const p = url.pathname;
    if (p.startsWith('/api/logist-kanban/templates')) {
      const kind = url.searchParams.get('kind');
      return json({ templates: TEMPLATES.filter(t => !kind || t.kind === kind), canManageShared: true, projects: [] });
    }
    if (p === '/api/logist-kanban/v2/board') return json(board(url));
    if (p === '/api/logist-kanban/v2/my') {
      const mine = tasks.map(withCan);
      return json({ tasks: mine, days: 90, counts: { new: 1, in_work: 2, control: 1, done: 1, waitingMe: 2 }, viewer: viewer() } satisfies LogistMyResponse);
    }
    let m = p.match(/^\/api\/logist-kanban\/v2\/deal\/(\d+)$/);
    if (m) return json({ dealId: Number(m[1]), tasks: tasks.slice(1, 5).map(withCan), hidden: 1, viewer: viewer() } satisfies LogistDealResponse);
    m = p.match(/^\/api\/logist-kanban\/v2\/task\/(\d+)\/suppliers$/);
    if (m) return asManager() ? json({ error: 'Поставщики и закупки видны только логистам', code: 'forbidden' }, 403) : json(MOCK_SUPPLIERS());
    if (p === '/api/logist-kanban/v2/suppliers/settings') {
      if (init?.method === 'PUT') mockTripCost = Math.max(0, Math.round(Number(JSON.parse(String(init.body ?? '{}')).tripCost) || 0));
      return json({ tripCost: mockTripCost, canEdit: true } satisfies SupplierSettingsResponse);
    }
    m = p.match(/^\/api\/logist-kanban\/v2\/task\/(\d+)\/answer(\/status|\/dict)?$/);
    if (m) return mockAnswer(Number(m[1]), m[2] ?? '', url, init, json);
    m = p.match(/^\/api\/logist-kanban\/v2\/task\/(\d+)\/action$/);
    if (m) { const r = act(Number(m[1]), JSON.parse(String(init?.body ?? '{}'))); return json(r.body, r.status); }
    m = p.match(/^\/api\/logist-kanban\/v2\/task\/(\d+)$/);
    if (m) {
      const t = tasks.find(x => x.id === Number(m![1]));
      if (!t) return json({ error: 'Задача не найдена', code: 'not_found' }, 404);
      return json({
        task: withCan(t), viewer: viewer(), chatId: 1, chat: chatOf(t),
        description: t.section === 'request' ? MOCK_DESC.replace(/\[[^\]]*\]/g, ' ') : 'Описание задачи из Битрикса.',
        fields: t.section === 'request' ? MOCK_FIELDS : [], products: t.section === 'request' ? productRows(MOCK_FIELDS) : [],
        results: t.result ? [t.result] : [],
      } satisfies LogistTaskDetailsResponse);
    }
    if (p === '/api/logist-kanban/v2/upload') return json({ files: [{ token: 'mock', name: 'файл' }] });
    return orig(input, init);
  };
}

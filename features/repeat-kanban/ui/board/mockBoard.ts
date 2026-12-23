// ТОЛЬКО для разработки: `?mock=1` в dev рисует доску повторки без API и Битрикса (по образцу
// big-deals-kanban/ui/mockBoard.ts). В проде флаг игнорируется (RepeatKanbanPage: NODE_ENV !== 'production').
// Поиск, «Мои задачи», фильтр задач и «Показать ещё» применяются здесь же, грубо — чтобы проверить вид, а не движок.
import { COLUMNS, type ColumnKey } from '../../engine/config';
import type { KanbanCard, KanbanColumn, RepeatBoard, TodaySection } from '../../engine/board';
import type { RepeatTaskState } from '../../engine/tasks';
import type { TagDef } from '../../engine/tagColors';

export const MOCK_MANAGERS = [
  { id: '201', name: 'Алексей Смирнов', load: 4 }, { id: '202', name: 'Мария Кузнецова', load: 11 },
  { id: '203', name: 'Дмитрий Попов', load: 7 }, { id: '204', name: 'Екатерина Васильева-Константинопольская', load: 2, off: 'bitrix_off' as const },
  { id: '205', name: 'Сотрудник #4407', load: 3, off: 'leaving' as const },
];
const ME = '201';
const NAMES = ['ООО «СтройИнвест»', 'Иванов Пётр Сергеевич', 'ИП Сидоренко А. В.', 'ООО «Загородные дома Подмосковья и Северо-Запада»', 'Петрова Анна', 'СК «Фундамент»', 'Ковалёв Игорь'];
const GROUPS = ['Газобетон', 'Кирпич облицовочный', 'Кровля металлочерепица', 'Утеплитель Минеральная вата', 'ЖБИ плиты перекрытия'];
const TYPES = ['foreman', 'construction_org', 'self_builder', null, 'own_needs_org'];
const STATES: RepeatTaskState[] = ['unread', 'pending', 'in_progress', 'control', 'done'];
const TAGS: TagDef[] = [
  { id: 1, name: 'VIP', color: 'red', system: true },
  { id: 2, name: 'Строит дом', color: 'orange', system: true },
  { id: 3, name: 'Перезвонить весной', color: 'yellow', system: false },
];
const DAY = 86_400_000;
/** Как taskBucketOf движка (engine/board.ts — серверный модуль, в клиент его не тянем). */
function taskBucketOf(c: KanbanCard): string {
  const t = c.task;
  if (!t || t.state === 'deferred') return 'none';
  if (t.state === 'done' || t.state === 'control') return t.state;
  if (t.deadlineAt && new Date(t.deadlineAt).getTime() < Date.now()) return 'overdue';
  return t.state === 'unread' ? 'unread' : 'work';
}
const iso = (ms: number) => new Date(ms).toISOString();
/** Сколько карточек в колонке «всего» (на моке — чтобы проверить «Показать ещё» и пустые колонки). */
const TOTAL: Partial<Record<ColumnKey, number>> = { pool_hot: 7, pool_1: 55, pool_2_4: 12, pool_5: 3, touch_0: 4, touch_1: 3, touch_2: 2, touch_3: 2, st_called: 3, st_supply: 0, st_offer: 2, st_cheaper: 0, st_reserved: 1, st_sold: 2, review: 3, brak: 2, hidden: 1 };
const PAGE = 40;

function card(column: ColumnKey, n: number): KanbanCard {
  const now = Date.now();
  const mgr = MOCK_MANAGERS[n % MOCK_MANAGERS.length];
  const isPool = column.startsWith('pool') || column === 'hidden' || column === 'brak';
  const inWork = column.startsWith('touch') || column.startsWith('st_') || column === 'review';
  const purchases = column === 'pool_1' ? 1 : column === 'pool_5' ? 5 + (n % 4) : 1 + (n % 4);
  const lastDelivered = now - ((column === 'pool_hot' ? 3 + (n % 15) : 30 + ((n * 37) % 500)) * DAY);
  const dealId = 700_000 + n;
  const hasTask = inWork && n % 4 !== 3;
  const state = STATES[n % STATES.length];
  const touches = column === 'touch_1' ? 1 : column === 'touch_2' ? 2 : column === 'touch_3' ? 3 : 0;
  return {
    column, clientKey: `${n % 5 === 0 ? 'k' : 'c'}${100_000 + n}`, clientType: n % 5 === 0 ? 'company' : 'contact', clientId: 100_000 + n,
    name: n % 11 === 10 ? null : NAMES[n % NAMES.length], managerId: mgr.id, managerName: mgr.name, currentManager: null,
    purchases, sumDelivered: 80_000 + ((n * 211_000) % 4_800_000), lastDeliveredAt: iso(lastDelivered), lastDeliveredGroup: GROUPS[n % GROUPS.length],
    lastDeliveredDealId: 600_000 + n, repeatChance: 0.3, expectedValue: 120_000, potential: 90_000 + ((n * 53_000) % 900_000), potentialInfo: null,
    profileType: TYPES[n % TYPES.length],
    deal: inWork ? {
      dealId, funnelId: 2, stageId: column === 'review' ? 'C2:LOSE' : 'C2:3', stageName: column === 'review' ? 'Отказ: дорого' : 'Созвонился, уточнил материалы',
      amount: column.startsWith('st_') ? 150_000 + ((n * 91_000) % 2_000_000) : null, createdAt: iso(now - (5 + n % 10) * DAY),
      lostAt: column === 'review' ? iso(now - 2 * DAY) : null, soldAt: column === 'st_sold' ? iso(now - DAY) : null, deliveredAt: null, managerId: mgr.id,
      group: GROUPS[(n + 1) % GROUPS.length], hasTask,
      nextActivity: hasTask ? (n % 3 === 0 ? null : { at: iso(now + (n % 3 === 1 ? -DAY : 2 * DAY)), type: 'Звонок', name: 'Перезвонить по материалам' }) : undefined,
    } : null,
    lastLost: isPool && n % 6 === 2 ? { dealId: 690_000 + n, funnelId: 2, stageId: 'C2:LOSE', stageName: 'Отказ: купил у других', amount: null, createdAt: iso(now - 90 * DAY), lostAt: iso(now - 60 * DAY), soldAt: null, deliveredAt: null, managerId: mgr.id } : null,
    attempts: column.startsWith('touch') || column === 'review' ? {
      startAt: iso(now - 6 * DAY), days: Array.from({ length: touches }, (_, i) => new Date(now - (5 - i) * DAY).toISOString().slice(0, 10)),
      count: touches, reached: column === 'touch_2' && n % 2 === 0, daysSinceStart: 6,
    } : null,
    calls: inWork ? [{ at: iso(now - (n % 4) * DAY - 3600_000), sec: n % 3 ? 140 : 12, missed: n % 3 === 0, inbound: false }] : [],
    missedCalls: inWork ? n % 3 : 0,
    task: hasTask ? {
      id: 900_000 + n, dealId, title: 'Повторная продажа', state, createdById: ME, createdByName: 'Осипов Илья', responsibleId: mgr.id, responsibleName: mgr.name,
      createdAt: iso(now - 4 * DAY), deadlineAt: iso(now + (n % 3 === 0 ? -2 : 2) * DAY), changedAt: iso(now - 2 * DAY), closedAt: null, participants: n % 2 ? [ME] : [],
    } : null,
    review: null,
    brak: column === 'brak' ? { reason: 'Не строится', comment: 'Объект продан', by: 'Осипов И.', at: iso(now - 9 * DAY) } : null,
    hidden: column === 'hidden' ? { until: new Date(now + 40 * DAY).toISOString().slice(0, 10), comment: 'Стройка весной', by: 'Осипов И.', at: iso(now - 3 * DAY) } : null,
    woke: null, lostEarly: column === 'review' && n % 2 === 0, sleeping: column.startsWith('pool') && n % 4 === 1, atRisk: false,
    freshDays: column === 'pool_hot' ? 3 + (n % 15) : null, lastOutcome: n % 6 === 2 ? 'lost' : 'won', dozvonFail: column === 'review' && n % 3 === 1,
    hideRequest: column === 'pool_2_4' && n % 5 === 1 ? { until: new Date(now + 60 * DAY).toISOString().slice(0, 10), comment: 'Строится весной', by: mgr.name, at: iso(now - DAY) } as KanbanCard['hideRequest'] : null,
    wrongFunnel: null, openDealInBrak: null, returned: column === 'pool_hot' && n % 7 === 0 ? { at: iso(now - 3600_000), missed: true } : null,
    members: n % 9 === 4 ? [{ key: `c${200_000 + n}`, source: 'auto_contact', name: 'Тот же человек' }] : [],
    tags: n % 4 === 0 ? [1] : n % 4 === 1 ? [2, 3] : [],
    offer: isPool ? [{ group: GROUPS[(n + 2) % GROUPS.length], source: 'history', after: null }, { group: GROUPS[(n + 3) % GROUPS.length], source: 'chain', after: GROUPS[n % GROUPS.length] }, { group: 'Сухие смеси', source: 'priority', after: null }] : [],
    ai: n % 5 === 0 ? { id: n, at: iso(now - (n % 20) * DAY), fresh: n % 20 < 14, newCalls: n % 3 } : null,
    aiCalls: n % 5 === 0 ? undefined : n % 7, aiRequest: null,
    queued: column === 'pool_1' && n % 8 === 3 ? { id: n, managerId: mgr.id, by: 'Осипов И.', at: iso(now + 2 * DAY) } : null,
  };
}

export function mockRepeatBoard(o: { q: string; mine: boolean; tasks: string[]; limits: Partial<Record<ColumnKey, number>> }): RepeatBoard {
  let n = 0;
  const q = o.q.trim().toLowerCase();
  const keep = (c: KanbanCard) => (!q || (c.name ?? '').toLowerCase().includes(q) || String(c.clientId).includes(q))
    && (!o.mine || !!c.task?.participants.includes(ME) || c.task?.createdById === ME)
    && (!o.tasks.length || o.tasks.includes(taskBucketOf(c)));
  const columns: KanbanColumn[] = COLUMNS.map(def => {
    const all = Array.from({ length: TOTAL[def.key] ?? 0 }, () => card(def.key, ++n)).filter(keep);
    const shown = all.slice(0, o.limits[def.key] ?? PAGE);
    return {
      key: def.key, total: all.length, cards: shown,
      sum: all.reduce((s, c) => s + (c.deal?.amount ?? 0), 0), potential: all.reduce((s, c) => s + (c.potential ?? 0), 0),
      avgAgeDays: all.length ? 12 : null, noTask: all.filter(c => !c.task).length, overdue: all.filter(c => taskBucketOf(c) === 'overdue').length,
      sleeping: all.filter(c => c.sleeping).length,
    };
  });
  const cards = columns.flatMap(c => c.cards);
  const control = cards.filter(c => c.task?.state === 'control');
  const overdue = cards.filter(c => taskBucketOf(c) === 'overdue');
  const review = columns.find(c => c.key === 'review')!.cards;
  const today: TodaySection[] = [
    { key: 'control', title: 'Ждут приёмки', hint: 'Менеджер сдал задачу — примите или верните', total: control.length, cards: control },
    { key: 'overdue', title: 'Просрочены', hint: 'Срок задачи прошёл', total: overdue.length, cards: overdue },
    { key: 'review', title: 'Отказы на проверке', hint: 'Подтвердить брак или вернуть менеджеру', total: review.length, cards: review },
    { key: 'hide_request', title: 'Предлагают скрыть', hint: 'Менеджер просит скрыть из пула', total: 0, cards: [] },
    { key: 'custom:1', title: 'Крупные в работе', hint: 'Своя колонка', total: 2, cards: cards.filter(c => c.deal?.amount).slice(0, 2), custom: {
      id: 1, own: true, shared: false, example: false, ownerName: null, filters: { ltvMin: 2_000_000 }, alert: { noCallDays: 3 },
      ltv: 6_400_000, dealSum: 1_900_000, alerts: Object.fromEntries(cards.filter(c => c.deal?.amount).slice(0, 1).map(c => [c.clientKey, 'Нет звонка 4 дня'])), alertCount: 1,
      metric: { ready: false, days: 3, inN: 2, inShipped: 0, restN: 100, restShipped: 4 } as NonNullable<TodaySection['custom']>['metric'],
    } },
  ];
  const typeCounts: Record<string, number> = { foreman: 30, construction_org: 22, self_builder: 18, none: 12 };
  return {
    generatedAt: new Date().toISOString(), dataAt: new Date(Date.now() - 7 * 60_000).toISOString(),
    managers: MOCK_MANAGERS, selectedManagers: [], columns, typeCounts, poolGroupCounts: Object.fromEntries(GROUPS.map((g, i) => [g, 20 - i * 3])),
    tagDefs: TAGS, tagCounts: { 1: 20, 2: 12, 3: 9 }, offerCounts: { 'Сухие смеси': 40, Газобетон: 22 }, aiCounts: { yes: 10, new: 4, no: 60, requested: 1, candidate: 7 },
    taskCounts: { none: 70, unread: 5, work: 8, overdue: 4, control: 3, done: 2 }, outcomeCounts: { won: 60, lost: 12 }, shipCountCounts: { '1': 55, '2': 10 },
    kpi: {
      pool: 77, poolPotential: 31_000_000, totalPotential: 58_400_000, inWork: 11, inWorkPotential: 4_100_000, reached: 4, funnel: 8, funnelSum: 6_300_000,
      tasksOverdue: overdue.length, tasksControl: control.length, noTaskInWork: 5, review: 3, reviewEarly: 1, brak: 2, hidden: 1,
      hot: 7, hotPotential: 3_200_000, hotClosing: 2, workedByTask: 14,
    },
    horizon: { months: 12, shown: 21_340, total: 54_102 }, viewerBitrixId: ME, canSeeAnalytics: true, canManageSettings: true, notice: null, searchEmpty: q && columns.every(c => c.total === 0) ? { horizon: true } : undefined, canManage: true, taskLimit: 10, reassignEnabled: true,
    managerLoad: Object.fromEntries(MOCK_MANAGERS.map(m => [m.id, m.load])), mergeEnabled: true,
    brak: {}, today,
  };
}

/** «Ничьи задачи» для ?mock=1 (OrphansView). */
export const mockOrphans = {
  verified: true,
  owners: [
    { id: '901', name: 'Петров Илья', department: 'ОП Москва 2', reason: 'bitrix_off' as const, tasks: 3 },
    { id: '902', name: 'Менеджер 60', department: null, reason: 'dismissed' as const, tasks: 1 },
    { id: '903', name: 'Соколова Анна', department: 'ОП Москва 1', reason: 'leaving' as const, tasks: 1 },
  ],
  tasks: [
    { taskId: 500101, title: 'Позвонить: уточнить кровлю на второй этаж', status: 2, deadlineAt: '2026-12-01T16:00:00Z', createdAt: '2026-11-20T09:00:00Z', dealId: 300101, dealTitle: 'Повторная', dealOnOwner: true, clientKey: 'c1', clientName: 'Иванов Пётр Сергеевич', ownerId: '901' },
    { taskId: 500102, title: 'Предложить утеплитель к газобетону', status: 3, deadlineAt: '2026-12-20T16:00:00Z', createdAt: '2026-12-02T09:00:00Z', dealId: 300102, dealTitle: 'Повторная', dealOnOwner: false, clientKey: 'k2', clientName: 'ООО «СтройИнвест» — очень длинное название компании для проверки переноса', ownerId: '901' },
    { taskId: 500103, title: 'Перезвонить весной', status: 6, deadlineAt: null, createdAt: '2026-10-11T09:00:00Z', dealId: 300103, dealTitle: null, dealOnOwner: true, clientKey: 'c3', clientName: null, ownerId: '901' },
    { taskId: 500105, title: 'Отправить КП по кровле', status: 4, deadlineAt: '2026-12-12T16:00:00Z', createdAt: '2026-12-05T09:00:00Z', dealId: 300105, dealTitle: null, dealOnOwner: true, clientKey: 'c5', clientName: 'Сидоренко А. В.', ownerId: '903' },
    { taskId: 500104, title: 'Уточнить потребность', status: 1, deadlineAt: '2026-12-15T16:00:00Z', createdAt: '2026-12-10T09:00:00Z', dealId: null, dealTitle: null, dealOnOwner: false, clientKey: null, clientName: null, ownerId: '902' },
  ],
  recipients: [
    { id: '1', name: 'Мария Кузнецова', load: 4 }, { id: '2', name: 'Алексей Смирнов', load: 9 }, { id: '3', name: 'Дмитрий Попов', load: 2 },
  ],
};

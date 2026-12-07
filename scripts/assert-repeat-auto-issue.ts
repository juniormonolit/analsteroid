// Автопостановка задач повторки (ТЗ 07.12, п. 10): правило минимума, выбор «самого сладкого», разбор настройки.
// БД не нужна: autoIssueRule.ts — чистые функции. Запуск: npm run test:repeat-auto-issue
import assert from 'node:assert/strict';
import { autoIssueBlock, autoEligible, parseAutoIssue, pickSweetest, queueScore, type AutoIssueState } from '../features/repeat-kanban/engine/autoIssueRule.ts';
import type { KanbanCard } from '../features/repeat-kanban/engine/board.ts';

const card = (key: string, p: Partial<KanbanCard> = {}): KanbanCard => ({
  column: 'pool_1', clientKey: key, clientType: 'contact', clientId: 1, name: key, managerId: '10', managerName: 'М',
  purchases: 1, sumDelivered: 0, lastDeliveredAt: '2026-10-01', lastDeliveredGroup: null, lastDeliveredDealId: null,
  repeatChance: null, expectedValue: null, potential: null, potentialInfo: null, profileType: null, deal: null, lastLost: null,
  attempts: null, calls: [], missedCalls: 0, task: null, review: null, brak: null, hidden: null, woke: null, lostEarly: false,
  sleeping: false, atRisk: false, freshDays: null, lastOutcome: 'won', dozvonFail: false, hideRequest: null, wrongFunnel: null,
  openDealInBrak: null, returned: null, members: [], tags: [], offer: [], ai: null, queued: null, ...p,
} as KanbanCard);

// ── 1. Минимум задач ─────────────────────────────────────────────────────────
const dept = { minTasks: 5, dailyLimit: 3 };
const st = (p: Partial<AutoIssueState> = {}): AutoIssueState => ({ load: 4, pendingIssued: 0, issuedToday: 0, hasReadyQueue: false, inactive: false, ...p });
assert.equal(autoIssueBlock(st(), dept), null, '4 < 5 — ставим');
assert.equal(autoIssueBlock(st({ load: 0 }), dept), null);
assert.equal(autoIssueBlock(st({ load: 5 }), dept), 'enough_tasks', 'ровно 5 — не ставим');
assert.equal(autoIssueBlock(st({ load: 7 }), dept), 'enough_tasks');
assert.equal(autoIssueBlock(st({ load: 4, pendingIssued: 1 }), dept), 'enough_tasks', 'поставленная, но не досинканная задача считается');
assert.equal(autoIssueBlock(st({ issuedToday: 3 }), dept), 'daily_limit', 'дневной лимит M');
assert.equal(autoIssueBlock(st({ issuedToday: 2 }), dept), null);
assert.equal(autoIssueBlock(st({ hasReadyQueue: true }), dept), 'queue_first', 'очередь РОПа первая');
assert.equal(autoIssueBlock(st({ inactive: true }), dept), 'inactive');
assert.equal(autoIssueBlock(st({ load: 9 }), { minTasks: 10, dailyLimit: 3 }), null, 'N настраивается');

// ── 2. Кто годится ───────────────────────────────────────────────────────────
assert.ok(autoEligible(card('a')));
assert.ok(!autoEligible(card('a', { column: 'touch_0' })), 'в работе — нет');
assert.ok(!autoEligible(card('a', { column: 'st_offer' })), 'открытая сделка — нет');
assert.ok(!autoEligible(card('a', { column: 'brak' })));
assert.ok(!autoEligible(card('a', { column: 'hidden' })));
assert.ok(!autoEligible(card('a', { task: { id: 1 } as KanbanCard['task'] })), 'открытая задача — нет');
assert.ok(!autoEligible(card('a', { queued: { id: 1, managerId: '10', by: null, at: '' } })), 'в очереди — нет');
assert.ok(!autoEligible(card('a', { wrongFunnel: { dealId: 1 } as KanbanCard['wrongFunnel'] })), 'открыта первичная сделка — нет');

// ── 3. Самый сладкий ─────────────────────────────────────────────────────────
const plain = card('plain');
const foreman = card('foreman', { profileType: 'foreman' });
const hotForeman = card('hot', { profileType: 'foreman', column: 'pool_hot', freshDays: 21, potential: 2_000_000 });
assert.ok(queueScore(foreman, 0) > queueScore(plain, 0), 'прораб слаще неизвестного типа');
assert.equal(pickSweetest([plain, foreman, hotForeman], new Set())?.card.clientKey, 'hot');
assert.equal(pickSweetest([plain, foreman, hotForeman], new Set(['hot']))?.card.clientKey, 'foreman', 'недавно ставили — пропуск');
assert.equal(pickSweetest([plain, card('m', { profileType: 'foreman', members: [{ key: 'old', source: 'manual', name: null } as KanbanCard['members'][number]] })], new Set(['old']))?.card.clientKey,
  'plain', 'склеенный заказчик исключается и по ключу участника');
assert.equal(pickSweetest([card('x', { column: 'touch_1' })], new Set()), null, 'пусто — ничего');
// Равный score — свежая последняя отгрузка.
const older = card('older', { lastDeliveredAt: '2026-09-01' }), newer = card('newer', { lastDeliveredAt: '2026-11-20' });
assert.equal(pickSweetest([older, newer], new Set())?.card.clientKey, 'newer');
assert.equal(pickSweetest([newer, older], new Set())?.card.clientKey, 'newer');

// ── 4. Настройка ─────────────────────────────────────────────────────────────
assert.deepEqual(parseAutoIssue(undefined), []);
assert.deepEqual(parseAutoIssue({ departments: [{ ropId: '1860', enabled: true }] }),
  [{ ropId: '1860', enabled: true, minTasks: 5, dailyLimit: 3, templateId: null }], 'по умолчанию N=5, M=3');
assert.deepEqual(parseAutoIssue({ departments: [{ ropId: 77, minTasks: '7', dailyLimit: 2, templateId: 4 }] }),
  [{ ropId: '77', enabled: false, minTasks: 7, dailyLimit: 2, templateId: 4 }], 'выключено, пока не включили явно');
assert.deepEqual(parseAutoIssue({ departments: [{ ropId: 'x' }, { ropId: '1', minTasks: 0 }] }), [], 'мусор — мимо');
assert.throws(() => parseAutoIssue({ departments: [{ ropId: '1', minTasks: 0 }] }, true));
assert.throws(() => parseAutoIssue({ departments: [{ ropId: '1' }, { ropId: '1' }] }, true));

console.log('OK repeat auto-issue: минимум, лимит, очередь первая, выбор самого сладкого, настройка');

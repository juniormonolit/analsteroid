// Аналитика БЧ: клик по числу (собрание 14.12) — список задач ячейки совпадает с числом; период не упирается в «по».
// npm run test:big-analytics
import assert from 'node:assert/strict';
import { analyticsFromCards, analyticsPeriod } from '../features/big-deals-kanban/engine/analytics';
import type { BigTaskCard } from '../features/big-deals-kanban/engine/types';

const now = Date.parse('2026-12-14T12:00:00+03:00');
let n = 0;
const card = (who: string, column: string, amount: number, closed: 'won' | 'lost' | null = null): BigTaskCard => ({
  id: ++n, url: `https://x/task/${n}`, title: `Задача ${n}`, productGroup: 'Газобетон', client: 'ООО Ромашка',
  groupId: 74, groupShort: 'ОС', stageTitle: column, column, state: 'in_progress', createdAt: '2026-12-03T10:00:00+03:00',
  changedAt: '2026-12-03T10:00:00+03:00', inColumnSince: '2026-12-03T10:00:00+03:00', daysInColumn: 1, stuck: false,
  responsible: { id: who, name: `М${who}` }, creator: { id: '1', name: 'РОП' }, auditors: [], accomplices: [],
  deal: { id: 1000 + n, url: `https://x/deal/${n}`, title: 'Сделка', stageName: 'Счёт', amount, closed },
  taskAmount: null, related: [], productGroups: [], calls: null, fresh: null, note: null, unassigned: false,
} as unknown as BigTaskCard);
const cards = [card('7', 'sold', 500_000, 'won'), card('7', 'lost_check', 300_000), card('7', 'check', 900_000), card('8', 'assigned', 200_000)];
const actor = { userId: null, canManage: true, zone: 'all' as const };
const base = { actor, filters: {}, from: '2026-12-01', to: '2026-12-14', now };

const plain = analyticsFromCards(cards, base);
assert.equal(plain.drill, undefined, 'без drill список не отдаём');
const m7 = plain.managers.find(m => m.manager.id === '7')!;
for (const cat of ['tasks', 'open', 'sold', 'lost'] as const) {
  const d = analyticsFromCards(cards, { ...base, drill: { who: '7', cat } }).drill!;
  assert.equal(d.length, m7[cat], `менеджер 7, ${cat}`);
  const all = analyticsFromCards(cards, { ...base, drill: { who: 'all', cat } }).drill!;
  assert.equal(all.length, plain.total[cat], `итого, ${cat}`);
}
const t = analyticsFromCards(cards, { ...base, drill: { who: '7', cat: 'tasks' } }).drill!;
assert.deepEqual(t.map(r => r.amount), [900_000, 500_000, 300_000], 'сначала крупные');
assert.equal(t[0].outcome, 'open');
assert.equal(t[0].deal?.id, 1003);

// Декабрь целиком при «сегодня» 14.12: «по» в будущем обрезается до сегодня, «с» = 01.12 сохраняется.
assert.deepEqual(analyticsPeriod('2026-12-01', '2026-12-31', now), { from: '2026-12-01', to: '2026-12-14' });
assert.deepEqual(analyticsPeriod('2026-11-01', '2026-11-30', now), { from: '2026-11-01', to: '2026-11-30' });

console.log('assert-big-analytics-drill: OK');

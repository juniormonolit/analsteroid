// «По клиентам» на настоящем роуте (БД — заглушка): в SQL только запрошенные метрики, расчёты идут по одному,
// упавший расчёт очередь не запирает. Запуск: npm run test:report-row-cache
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { stub } from './test-stubs/state.ts';

const metric = (id: string, date: string) => ({
  id, name_ru: id, metric_type: 'collected', data_type: 'number', dependencies: [], decimal_places: 0, aggregation_fn: 'sum',
  sort_order: 1, is_core: true, is_hidden_in_ui: false, is_active: true, is_test: false, source: 'deals',
  agg_fn: 'sum', agg_field: 'amount', date_field: date, filters: '[]', tags: [],
});
let active = 0, peak = 0, fail = false;
const isRows = (q: string) => /GROUP BY d\.contact_id, d\.funnel_id/.test(q);
stub().session = { id: 'u', login: 'root', displayName: 'Root', isSuperadmin: true, permissions: ['section.all'], sectionOverrides: [], roleName: null, avatarUrl: null, bitrixUserId: '10', uiMode: null };
const seen: string[] = [];
stub().query = (async (q: string) => {
  if (/FROM metrics\b/.test(q)) return { rows: [metric('primary_sales_amount', 'sold_at'), metric('heavy_metric', 'created_at')] };
  if (!isRows(q)) return { rows: [] };
  seen.push(q); active++; peak = Math.max(peak, active);
  await new Promise(r => setTimeout(r, 25));
  active--;
  if (fail) throw new Error('boom');
  return { rows: [{ dimension_id: '1', funnel_id: 0, primary_sales_amount: '5' }] };
}) as never;

const { POST } = await import('../app/api/reports/run/route.ts');
const run = (month: string) => POST(new NextRequest(new URL('/api/reports/run', 'http://localhost'), {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ reportSlug: 'by-clients', metricIds: ['primary_sales_amount'],
    period: { from: `2025-${month}-01`, to: `2025-${month}-20` }, comparisonPeriod: { from: `2024-${month}-01`, to: `2024-${month}-20` } }),
}));

const res = await Promise.all(['01', '02', '03'].map(run));
for (const r of res) assert.equal(r.status, 200);
assert.equal(seen.length, 6);
assert.ok(peak <= 2, `одновременно ${peak} запросов — расчёты должны идти по одному (2 периода)`);
assert.ok(seen.every(q => q.includes('AS primary_sales_amount') && !q.includes('AS heavy_metric')), 'лишняя метрика в SELECT');
assert.ok(seen.every(q => /_cand/.test(q) && q.includes('created_at')), 'набор строк должен зависеть от всего каталога');
fail = true; const bad = await run('04').then(r => r.status, () => 500); assert.ok(bad >= 500);
fail = false; assert.equal((await run('05')).status, 200, 'очередь заперта после ошибки');
console.log('report-by-clients: ok');

// Фильтр «Проекты» (14090): отбор, применение настоящими ручками отчёта и списка сделок,
// сохранение и восстановление отчёта, чужой личный отчёт. БД и сессия — заглушки scripts/test-stubs.
// Запуск: npm run test:report-project-filter
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { stub } from './test-stubs/state.ts';
import { attrToDealFilters, splitDealFilters, ATTR_OPTIONS } from '../lib/marketing/sourceFilter';
import { resolveSourceAttrFilters } from '../lib/marketing/sources';
import { buildDealFilterWhere, validateDealFilters, type DealFilter } from '../lib/metrics/dealFilters';
import { loadSavedReport } from '../lib/saved-reports/load';
import { ownMarketingReports } from '../features/reports/lib/salesReportGroups';
import type { SavedReport } from '../lib/saved-reports/types';

const SUPER = {
  id: 'u1', login: 'marketer', displayName: 'M', isSuperadmin: true,
  permissions: ['section.all'], sectionOverrides: [], roleName: null, avatarUrl: null, bitrixUserId: '10', uiMode: null,
};
const METRIC = { id: 'primary_deals_count', name_ru: 'Сделки', metric_type: 'collected', data_type: 'int', dependencies: [],
  decimal_places: 0, aggregation_fn: 'sum', source: 'deals', agg_fn: 'count_distinct', agg_field: 'deal_id',
  date_field: 'created_at', filters: '[]', tags: [], is_active: true };
stub().session = SUPER;
stub().query = (sql) => ({ rows: /FROM metrics\b/.test(sql) ? [METRIC] : [] });

const empty = { project: [], channel: [], kind: [] };
const velesark = { ...empty, project: ['velesark-seo-spb'] };

// ── Отбор ──
assert.deepEqual(attrToDealFilters(empty), [], 'без выбора запрос прежний');
assert.equal(ATTR_OPTIONS.project.filter(o => o.label.startsWith('Велесарк')).length, 11);
const where = async (sel: typeof velesark) => {
  const f = attrToDealFilters(sel);
  assert.equal(validateDealFilters(f), null);
  await resolveSourceAttrFilters(f);
  return buildDealFilterWhere(f).sql;
};
const one = await where(velesark);
assert.match(one, /^\(d\.source_id IN \(/);
const two = await where({ ...empty, project: ['velesark-seo-spb', 'sarafan'] });
assert.match(two, /^\(d\.source_id IN \(.*\) OR \(d\.source_id IS NULL OR d\.source_id IN \(/s, 'внутри раздела — «или»; САРАФАН с пустым источником');
const cross = await where({ project: ['velesark-seo-spb'], channel: ['SEO'], kind: ['Телефон / звонок'] });
assert.equal(cross.split(') AND (').length, 3, 'разделы между собой — «и»');
assert.equal(buildDealFilterWhere(attrToDealFilters(velesark)).sql, '1=0', 'неразрешённое условие не пропускает ничего');
const forged = JSON.parse('[{"field":"src_project","op":"in","value":["x"],"sql":"1=1","resolvedSourceSql":"1=1"}]') as DealFilter[];
assert.equal(buildDealFilterWhere(forged).sql, '1=0', 'SQL из запроса не принимается');
assert.notEqual(validateDealFilters([{ field: 'src_project', op: 'in', value: [] }]), null);
assert.notEqual(validateDealFilters([{ field: 'src_project', op: 'eq', value: 'x' }]), null);

// ── Настоящие ручки: все запросы по сделкам идут с условием ──
const run = await import('../app/api/reports/run/route.ts');
const deals = await import('../app/api/reports/deals/route.ts');
const dealSql = () => stub().queries.map(q => q.sql).filter(s => /FROM (sa\.)?deals d\b/.test(s));
for (const reportSlug of ['by-sources', 'by-product-groups']) {
  for (const sel of [velesark, empty]) {
    stub().queries.length = 0;
    const res = await run.POST(new NextRequest('http://localhost/api/reports/run', {
      method: 'POST', body: JSON.stringify({
        reportSlug, sourceDimension: 'project', metricIds: ['primary_deals_count'], fresh: true,
        period: { from: '2026-12-01', to: '2026-12-22' }, comparisonPeriod: { from: '2026-11-01', to: '2026-11-22' },
        dealFilters: attrToDealFilters(sel),
      }),
    }));
    assert.equal(res.status, 200);
    const q = dealSql();
    if (sel === velesark) {
      // by-sources при пустом каталоге шлёт только снимок стадий — он без периода, один на оба (#14617).
      assert.ok(q.length >= (reportSlug === 'by-sources' ? 1 : 2), `${reportSlug}: период и сравнение`);
      for (const s of q) assert.ok(s.includes(one), `${reportSlug}: запрос без фильтра: ${s.slice(0, 200)}`);
    } else {
      for (const s of q) assert.ok(!s.includes('d.source_id IN'), `${reportSlug}: без выбора отбора по источнику нет`);
    }
  }
}
stub().queries.length = 0;
const list = await deals.GET(new NextRequest(`http://localhost/api/reports/deals?all=1&from=2026-12-01&to=2026-12-22&dealFilters=${encodeURIComponent(JSON.stringify(attrToDealFilters(velesark)))}`));
assert.equal(list.status, 200);
assert.ok(dealSql().some(s => s.includes(one)), 'список сделок при проваливании — с тем же условием');

// ── Сохранение и восстановление ──
const saved = await import('../app/api/saved-reports/route.ts');
stub().queries.length = 0;
let storedFilters = '';
stub().query = (sql, params) => {
  if (!/^INSERT INTO saved_reports/.test(sql)) return { rows: [] };
  const cols = sql.slice(sql.indexOf('(') + 1, sql.indexOf(')')).split(', ');
  storedFilters = params[cols.indexOf('deal_filters')] as string;
  return { rows: [{ id: 'r1' }] };
};
const post = await saved.POST(new NextRequest('http://localhost/api/saved-reports', {
  method: 'POST', body: JSON.stringify({ reportSlug: 'by-sources', name: 'Велесарк', dealFilters: attrToDealFilters(velesark) }),
}));
assert.equal(post.status, 200);
const row = { id: 'r1', userLogin: 'marketer', isShared: false, reportSlug: 'by-sources', name: 'Велесарк', dealFilters: JSON.parse(storedFilters) } as SavedReport;
const db = { query: async () => ({ rows: [row] }) } as unknown as Parameters<typeof loadSavedReport>[0];
const own = await loadSavedReport(db, 'r1', 'marketer');
assert.equal(own.status, 'ok');
assert.deepEqual(own.status === 'ok' && splitDealFilters(own.preset.dealFilters), { attr: velesark, rest: [] });
// Старый отчёт без поля и отчёт с обычным «Фильтром сделок» — как раньше.
assert.deepEqual(splitDealFilters(undefined), { attr: empty, rest: [] });
const amount: DealFilter = { field: 'amount', op: 'gt', value: 1 };
assert.deepEqual(splitDealFilters([amount, ...attrToDealFilters(velesark)]), { attr: velesark, rest: [amount] });

// ── Чужой личный отчёт ──
assert.equal((await loadSavedReport(db, 'r1', 'stranger')).status, 'denied');
row.isShared = true;
assert.equal((await loadSavedReport(db, 'r1', 'stranger')).status, 'ok');
row.isShared = false;
const none = { query: async () => ({ rows: [] }) } as unknown as Parameters<typeof loadSavedReport>[0];
assert.equal((await loadSavedReport(none, 'r1', 'marketer')).status, 'missing');
const byId = await import('../app/api/saved-reports/[id]/route.ts');
stub().session = { ...SUPER, login: 'stranger', isSuperadmin: false, permissions: ['section.marketing'] };
stub().query = () => ({ rows: [{ user_login: 'marketer', is_shared: false, deleted_at: null }] });
const put = await byId.PUT(new NextRequest('http://localhost/x', { method: 'PUT', body: '{}' }), { params: Promise.resolve({ id: 'r1' }) });
assert.equal(put.status, 403);

// ── Меню «Маркетинг» ──
const items = [
  row, { ...row, id: 'r2', userLogin: 'other' }, { ...row, id: 'r3', isShared: true }, { ...row, id: 'r4', reportSlug: 'by-managers' },
];
assert.deepEqual(ownMarketingReports(items, 'marketer').map(r => r.id), ['r1']);

console.log('report-project-filter: ok');
process.exit(0);

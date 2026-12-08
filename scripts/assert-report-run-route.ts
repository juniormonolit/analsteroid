// Кэш /api/reports/run на реальном route handler (задача 08.12), БД и сессия — заглушки
// scripts/test-stubs. Проверяет: повтор тех же параметров — из кэша без SQL и с тем же телом;
// «Обновить» (fresh) считает заново; другой пользователь со своим срезом — свой расчёт;
// одновременные одинаковые запросы склеиваются.
// Запуск: node --experimental-strip-types --import ./scripts/test-stubs/register.mjs scripts/assert-report-run-route.ts
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { stub } from './test-stubs/state.ts';

const SUPER = {
  id: 'u-super', login: 'root', displayName: 'Root', isSuperadmin: true,
  permissions: ['section.all'], sectionOverrides: [], roleName: null,
  avatarUrl: null, bitrixUserId: '10', uiMode: null,
};
const MOP = { ...SUPER, id: 'u-mop', login: 'mop', isSuperadmin: false, roleName: 'Менеджер', permissions: [], bitrixUserId: '501' };
const MOP2 = { ...MOP, id: 'u-mop2', login: 'mop2', bitrixUserId: '502' };

const req = (body: unknown) => new NextRequest(new URL('/api/reports/run', 'http://localhost'), {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const body = {
  reportSlug: 'by-managers',
  period: { from: '2025-09-01', to: '2025-09-30' },
  comparisonPeriod: { from: '2025-08-01', to: '2025-08-31' },
  metricIds: ['all_core'],
};
const withoutMeta = (j: Record<string, unknown>) => { const { meta: _m, ...rest } = j; void _m; return rest; };

const { POST } = await import('../app/api/reports/run/route.ts');
const { clearRunCache } = await import('../lib/reports/runCache.ts');
stub().query = () => ({ rows: [] });

async function run(session: unknown, b: unknown) {
  stub().session = session;
  const before = stub().queries.length;
  const res = await POST(req(b));
  assert.equal(res.status, 200, `status ${res.status}`);
  const json = await res.json() as Record<string, unknown> & { meta: { cacheHit: boolean; cacheShared?: boolean } };
  return { json, sql: stub().queries.length - before };
}

clearRunCache();
const first = await run(SUPER, body);
assert.equal(first.json.meta.cacheHit, false);
assert.ok(first.sql > 0, 'первый запуск ходит в БД');

const second = await run(SUPER, { ...body, metricIds: ['all_core'] });
assert.equal(second.json.meta.cacheHit, true);
assert.equal(second.sql, 0, 'повтор — без SQL');
assert.deepEqual(withoutMeta(second.json), withoutMeta(first.json));

// Порядок полей тела не важен.
const reordered = await run(SUPER, { metricIds: ['all_core'], comparisonPeriod: body.comparisonPeriod, period: body.period, reportSlug: 'by-managers' });
assert.equal(reordered.json.meta.cacheHit, true);

// «Обновить».
const fresh = await run(SUPER, { ...body, fresh: true });
assert.equal(fresh.json.meta.cacheHit, false);
assert.ok(fresh.sql > 0);
assert.deepEqual(withoutMeta(fresh.json), withoutMeta(first.json));

// Другой период — свой расчёт.
const other = await run(SUPER, { ...body, period: { from: '2025-10-01', to: '2025-10-31' } });
assert.equal(other.json.meta.cacheHit, false);

// Срез доступа: два МОПа с одинаковым телом не делят кэш, и МОП не получает отчёт админа.
const mop = await run(MOP, body);
assert.equal(mop.json.meta.cacheHit, false);
const mop2 = await run(MOP2, body);
assert.equal(mop2.json.meta.cacheHit, false);
const mopAgain = await run(MOP, body);
assert.equal(mopAgain.json.meta.cacheHit, true);

// Склейка: три одновременных одинаковых запроса — один расчёт.
clearRunCache();
stub().session = SUPER;
const sqlBefore = stub().queries.length;
const all = await Promise.all([POST(req(body)), POST(req(body)), POST(req(body))]);
const metas = await Promise.all(all.map(async r => (await r.json() as { meta: { cacheHit: boolean; cacheShared?: boolean } }).meta));
assert.equal(metas.filter(m => !m.cacheHit).length, 1, 'считает только первый');
assert.equal(metas.filter(m => m.cacheShared).length, 2, 'остальные ждут его');
assert.ok(stub().queries.length - sqlBefore <= fresh.sql, 'SQL — не больше, чем у одного запуска');

console.log('OK reports/run cache on route handler');
process.exit(0);

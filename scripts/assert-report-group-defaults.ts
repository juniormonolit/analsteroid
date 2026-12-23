// Группы отчётов (#14208): свёрнуты по умолчанию, раскрытое сохраняется, «Скачать» берёт два уровня,
// группировка по самой сущности отчёта — плоская. Запуск: npm run test:report-group-defaults
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { groupIds, openWhileSearching, searchRows, toggleExpanded } from '../features/reports/lib/groupExpansion';
import { buildExportTable } from '../features/reports/lib/tableExport';
import { groupingRepeatsEntity } from '../lib/marketing/dimensions';

register('./test-stubs/tsx-hooks.mjs', import.meta.url);
const { ReportTable } = await import('../features/reports/ui/ReportTable');

const cell = (v: number) => ({ current: v, comparison: null, delta: null, deltaPct: null });
const leaf = (id: string, name: string, v: number) => ({ dimensionId: id, dimensionName: name, teamId: null, teamName: null, deltas: { deals: cell(v) } });
const group = (id: string, name: string, children: unknown[]) => ({ ...leaf(id, name, 9), isGroup: true, children });
// Город → отдел → своя группа → участники (самая глубокая вложенность).
const rows = [group('__branch__СПб', 'Город-А', [group('__team__a', 'Отдел-А', [
  group('__ugroup__1', 'Группа-А', [leaf('1', 'Иванов', 4)]),
  leaf('2', 'Петров', 5),
])])] as never[];
const metrics = [{ id: 'deals', nameRu: 'Сделки', dataType: 'number', decimalPlaces: 0, metricType: 'collected', tags: [] }] as never[];

const render = (grouping: string, searchOpen: unknown = null) => renderToStaticMarkup(createElement(ReportTable, {
  rows, totals: null, metrics, comparisonDisplay: 'current', isLoading: false, grouping: grouping as never,
  dimensionLabel: 'Строка', searchOpen: searchOpen as never,
}));

// По умолчанию видна только верхняя группа — при любой группировке («none» — свои группы).
for (const grouping of ['team', 'branch', 'none']) {
  const html = render(grouping);
  assert.ok(html.includes('Город-А'), grouping);
  for (const name of ['Отдел-А', 'Группа-А', 'Иванов', 'Петров']) assert.ok(!html.includes(name), `${grouping}: ${name}`);
}
// Поиск раскрывает путь до найденного на любой глубине; остальные строки отобраны.
const match = (r: { dimensionName: string }) => r.dimensionName.includes('Иванов');
for (const topByName of [true, false]) {
  const found = searchRows(rows as never[], match as never, topByName);
  assert.deepEqual([...found.ids].sort(), ['__branch__СПб', '__team__a', '__ugroup__1']);
  const html = renderToStaticMarkup(createElement(ReportTable, {
    rows: found.rows as never, totals: null, metrics, comparisonDisplay: 'current', isLoading: false, grouping: 'branch' as never,
    dimensionLabel: 'Строка', searchOpen: { query: 'иванов', ids: found.ids },
  }));
  assert.ok(html.includes('Иванов') && !html.includes('Петров'));
  assert.ok(html.includes('Развернуть всё'));
}
// Название верхней группы находится только среди своих групп без группировки.
const byName = (r: { dimensionName: string }) => r.dimensionName === 'Город-А';
assert.equal(searchRows(rows as never[], byName as never, true).rows.length, 1);
assert.equal(searchRows(rows as never[], byName as never, false).rows.length, 0);
assert.deepEqual([...openWhileSearching(new Set(['a', 'b']), new Set(['b', 'c']))], ['a', 'c']);
assert.ok(render('none').includes('Развернуть всё'), 'свои группы без группировки');

// Раскрытое хранится по id: новые строки после обновления или сортировки его не меняют, новые группы свёрнуты.
let open = toggleExpanded(new Set<string>(), '__team__a');
assert.deepEqual([...open], ['__team__a']);
open = toggleExpanded(open, '__team__b');
assert.deepEqual([...toggleExpanded(open, '__team__b')], ['__team__a']);
assert.equal(open.has('__team__new'), false);
// «Развернуть всё» берёт и вложенные группы.
assert.deepEqual(groupIds(rows), ['__branch__СПб', '__team__a', '__ugroup__1']);

// Excel и копирование: два уровня, участники своей группы внутри отдела не задваивают сумму.
const table = buildExportTable({ dimensionLabel: 'Строка', metrics, rows, totals: null, grouping: 'branch' });
assert.deepEqual(table.rows.map(r => r.label), ['Город-А', 'Отдел-А']);
// Плоские проекты не задваиваются.
const flat = buildExportTable({ dimensionLabel: 'Проект', metrics, rows: [leaf('p1', 'Монолит', 1), leaf('p2', 'Атлант', 2)], totals: null, grouping: 'none' });
assert.deepEqual(flat.rows.map(r => r.label), ['Монолит', 'Атлант']);

// Плоский отчёт — только когда группировка совпадает с сущностью.
for (const [g, d] of [['src_project', 'project'], ['team', 'department'], ['branch', 'branch']] as const) assert.ok(groupingRepeatsEntity(g, d), g);
for (const [g, d] of [['src_project', 'brand'], ['src_channel', 'project'], ['src_kind', 'project'], ['team', 'project'], ['branch', 'department'], ['none', 'project'], ['total', 'project']] as const) {
  assert.equal(groupingRepeatsEntity(g, d), false, `${g}/${d}`);
}
// Плоский отчёт «Проект»: те же проекты и те же числа, что были внутри групп «значение × проект».
const { stub } = await import('./test-stubs/state.ts');
const { fetchBySources } = await import('../features/reports/engine/bySources');
const { splitAttrRowId } = await import('../lib/marketing/sourceAttrs');
stub().query = (sql) => {
  if (/FROM metrics\b/.test(sql)) return { rows: [{ id: 'deals', name_ru: 'Сделки', metric_type: 'collected', data_type: 'number', source: 'deals', agg_fn: 'count', agg_field: 'deal_id', date_field: 'date_create', is_active: true, is_test: false, tags: [], decimal_places: 0 }] };
  if (/GROUP BY d\.source_id, d\.funnel_id/.test(sql) && /\bdeals\b/.test(sql)) {
    return { rows: [['255', 3], ['CALL', 2], ['__null__', 4], ['999999', 1]].map(([dimension_id, deals]) => ({ dimension_id, funnel_id: 0, deals })) };
  }
  return { rows: [] };
};
const opts = { period: { from: new Date('2026-12-01'), to: new Date('2026-12-22') }, sourceDimension: 'project' as const };
const plain = await fetchBySources(opts);
const paired = await fetchBySources({ ...opts, splitByAttr: 'project' });
const numbers = (list: typeof plain) => list.map(r => [splitAttrRowId(r.dimensionId).value, r.dimensionName, r.metrics.deals]).sort();
assert.equal(plain.length, 3);
assert.equal(plain.reduce((n, r) => n + (r.metrics.deals ?? 0), 0), 10);
assert.deepEqual(numbers(plain), numbers(paired));
// Прежняя группировка давала ровно по одной строке в группе — поэтому второй уровень не нужен.
assert.equal(new Set(paired.map(r => r.teamId)).size, paired.length);
console.log('OK: группы отчётов');

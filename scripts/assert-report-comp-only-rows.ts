// Баг 22.12 «итого не соответствует по отделам»: строки «только в прошлом периоде» попадают в таблицу, и для
// суммируемых метрик сумма строк = «Итого» и в «Тек.», и в «Пред.» (в т.ч. по отделам). npm run test:report-comp-only (без БД).
import assert from 'node:assert/strict';
import { addComparisonOnlyRows } from '../features/reports/engine/compOnlyRows';
import { computeCalculated, computeTotals } from '../features/reports/engine/calculated';
import type { Metric, ReportRow } from '../lib/metrics/types';

const M = (id: string, metricType: string, extra: Partial<Metric> = {}) => ({ id, metricType, aggregationFn: 'sum', formula: null, ...extra } as unknown as Metric);
const metrics = [
  M('deals', 'collected'), M('sales', 'collected'), M('plan', 'external'),
  M('median_h', 'collected_none', { aggregationFn: 'none' }),
  M('cr', 'calculated', { formula: '[sales] / [deals] * 100' }),
];
const calc = metrics.filter(m => m.metricType === 'calculated');
const row = (id: string, teamId: string | null, m: Record<string, number | null>): ReportRow =>
  ({ dimensionId: id, dimensionName: `М${id}`, teamId, teamName: teamId, branchName: teamId ? 'МСК' : null, metrics: m });

const cur = [row('1', 'ОС', { deals: 10, sales: 3, plan: 5, median_h: 2 }), row('2', 'НЦ', { deals: 4, sales: 1, plan: 2, median_h: 1 })];
const comp = [
  row('1', 'ОС', { deals: 8, sales: 2, plan: 5, median_h: 3 }),
  row('3', 'ОС', { deals: 6, sales: 2, plan: 4, median_h: 5 }),   // ушёл: сделок сейчас нет
  row('4', null, { deals: 2, sales: 0, plan: null, median_h: null }), // вне оргструктуры → «Без отдела»
];

const merged = addComparisonOnlyRows(cur, comp, metrics).map(r => ({ ...r, metrics: computeCalculated(r.metrics, calc) }));
assert.deepEqual(merged.map(r => r.dimensionId), ['1', '2', '3', '4'], 'прошлые строки — в конце, без дублей');
const ghost = merged.find(r => r.dimensionId === '3')!;
assert.equal(ghost.compOnly, true);
assert.equal(ghost.teamId, 'ОС', 'отдел — из прошлой строки');
assert.equal(ghost.metrics.deals, 0, 'суммируемые — 0');
assert.equal(ghost.metrics.median_h, null, 'несуммируемые — «—»');
assert.equal(ghost.metrics.cr, null, '0/0 — «—», не NaN');
assert.equal(merged.find(r => r.dimensionId === '4')!.teamId, null);
assert.equal(cur.length, 2, 'вход не мутирует');

// Инвариант: «Итого» в обеих колонках = сумма строк, и по отделам тоже.
const compMap = new Map(comp.map(r => [r.dimensionId, r]));
const totalsCur = computeTotals(merged, metrics), totalsComp = computeTotals(comp, metrics);
for (const id of ['deals', 'sales', 'plan']) {
  const sumCur = merged.reduce((a, r) => a + (r.metrics[id] ?? 0), 0);
  const sumComp = merged.reduce((a, r) => a + (compMap.get(r.dimensionId)?.metrics[id] ?? 0), 0);
  assert.equal(sumCur, totalsCur[id], `Тек. ${id}`);
  assert.equal(sumComp, totalsComp[id], `Пред. ${id}: строки = Итого`);
  const byTeam = (team: string | null) => merged.filter(r => r.teamId === team).reduce((a, r) => a + (compMap.get(r.dimensionId)?.metrics[id] ?? 0), 0);
  assert.equal(byTeam('ОС') + byTeam('НЦ') + byTeam(null), totalsComp[id], `Пред. ${id}: отделы = Итого`);
}
// Без прошлого периода (пачка) — ничего не добавляется.
assert.equal(addComparisonOnlyRows(cur, [], metrics), cur);

console.log('assert-report-comp-only-rows: ok');

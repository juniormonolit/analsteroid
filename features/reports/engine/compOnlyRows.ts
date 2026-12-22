// Строки «только в прошлом периоде» (баг владельца 22.12: «итого не соответствует по отделам»).
// Ответ /api/reports/run строил строки по ТЕКУЩЕМУ периоду, а «Итого · Пред.» — по ВСЕМ строкам прошлого:
// менеджер (группа, источник…), у которого сейчас нет ни одной сделки, в «Пред.» сидел только в «Итого»,
// и сумма отделов расходилась с ним (пример: 855 против 1 053 сделок). Теперь такая строка есть и в таблице:
// текущие суммируемые метрики = 0 (сделок не было), прочие — null (их дорисуют обогащения по id строки или
// останутся «—»), прошлые значения — на месте. Отдел и филиал — из прошлой строки. ЧИСТАЯ функция,
// тест — scripts/assert-report-comp-only-rows.ts.
import type { Metric, ReportRow } from '@/lib/metrics/types';

/** Суммируемая метрика: её «Итого» — сумма строк (computeTotals), значит у строки без сделок она = 0. */
export function isSummableMetric(m: Pick<Metric, 'metricType' | 'aggregationFn'>): boolean {
  return m.metricType === 'collected' || (m.metricType === 'external' && m.aggregationFn === 'sum');
}

export function addComparisonOnlyRows(current: ReportRow[], comparison: ReportRow[], allMetrics: Pick<Metric, 'id' | 'metricType' | 'aggregationFn'>[]): ReportRow[] {
  const have = new Set(current.map(r => r.dimensionId));
  const summable = new Set(allMetrics.filter(isSummableMetric).map(m => m.id));
  const extra: ReportRow[] = [];
  for (const c of comparison) {
    if (have.has(c.dimensionId)) continue;
    have.add(c.dimensionId);
    const metrics: Record<string, number | null> = {};
    for (const id of Object.keys(c.metrics)) metrics[id] = summable.has(id) ? 0 : null;
    extra.push({ ...c, metrics, compOnly: true });
  }
  return extra.length ? [...current, ...extra] : current;
}

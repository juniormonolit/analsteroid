// Выбор collected-метрик для основного запроса отчёта (задача 08.12 «долго грузит отчёты»).

// Факты, которые planMetrics читает из строк напрямую (план периода, planMetrics.ts),
// — считаются всегда, даже если в отчёте не запрошены.
const ALWAYS_COLLECTED_IDS = ['primary_sales_amount', 'repeat_sales_amount', 'primary_shipments_amount', 'repeat_shipments_amount'];

/** Какие collected-метрики считать (null — все). Общий для разрезов по менеджерам и товарным группам. */
export function selectedCollectedIds(collected: { id: string }[], only: string[] | undefined): Set<string> | null {
  if (!only) return null;
  const want = new Set([...only, ...ALWAYS_COLLECTED_IDS]);
  return new Set(collected.map(m => m.id).filter(id => want.has(id)));
}

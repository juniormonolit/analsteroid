// Резюме по менеджеру — чистые правила (без БД): период сравнения, отклонение от отдела, порядок «худшие первыми».
// Проверяет scripts/assert-tasker-manager-summary.ts (npm run test:tasker).
import type { TaskerMetric, TaskerPeriod, TaskerSummaryMetric } from './types';

const pad = (n: number) => String(n).padStart(2, '0');

/** Последний полный календарный месяц до сегодняшнего (МСК, YYYY-MM-DD): 14.12 → 01.11–30.11. */
export function lastFullMonth(todayYmd: string): TaskerPeriod {
  const [y, m] = todayYmd.split('-').map(Number);
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  const last = new Date(Date.UTC(py, pm, 0)).getUTCDate();
  return { from: `${py}-${pad(pm)}-01`, to: `${py}-${pad(pm)}-${pad(last)}` };
}

/**
 * Отклонение от среднего отдела: проценты — разница в п.п., суммы/счётчики — в % от среднего отдела.
 * Знак — «+ лучше отдела / − хуже» с учётом направления (меньше = лучше разворачивает знак).
 */
export function gapOf(value: number | null, deptAvg: number | null, format: TaskerMetric['format'], higherIsBetter: boolean): { gap: number | null; unit: 'pp' | 'pct' } {
  const unit = format === 'percent' ? 'pp' : 'pct';
  if (value === null || deptAvg === null || !Number.isFinite(value) || !Number.isFinite(deptAvg)) return { gap: null, unit };
  let raw: number;
  if (unit === 'pp') raw = value - deptAvg;
  else {
    if (deptAvg === 0) return { gap: null, unit };
    raw = ((value - deptAvg) / Math.abs(deptAvg)) * 100;
  }
  const g = higherIsBetter ? raw : -raw;
  return { gap: Math.round(g * 10) / 10, unit };
}

/** Насколько плохо в относительной мере — чтобы сравнивать п.п. и % в одном списке (п.п. / среднее отдела). */
function severity(m: TaskerSummaryMetric): number {
  if (m.gap === null) return 0;
  if (m.gapUnit === 'pct') return -m.gap;
  return m.deptAvg ? (-m.gap / Math.abs(m.deptAvg)) * 100 : -m.gap;
}

/** Проседающие: есть данные, хуже отдела хотя бы на 0,5 п.п. / 1 %; худшие первыми; не больше limit. */
export function pickWeak(rows: TaskerSummaryMetric[], limit = 5): TaskerSummaryMetric[] {
  return rows
    .filter(m => m.enoughData && m.gap !== null && (m.gapUnit === 'pp' ? m.gap <= -0.5 : m.gap <= -1))
    .sort((a, b) => severity(b) - severity(a))
    .slice(0, limit);
}

/** Подпись отклонения: «−3,2 п.п.», «−18 %», «+1,5 п.п.». */
export function fmtGap(gap: number | null, unit: 'pp' | 'pct'): string {
  if (gap === null) return '—';
  const sign = gap > 0 ? '+' : gap < 0 ? '−' : '';
  const abs = Math.abs(gap);
  const num = unit === 'pct' ? String(Math.round(abs)) : abs.toFixed(1).replace('.', ',');
  return `${sign}${num} ${unit === 'pp' ? 'п.п.' : '%'}`;
}

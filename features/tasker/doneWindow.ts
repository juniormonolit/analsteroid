// «Выполнено за 7 / 30 / 90 дней» на доске Задачника (отзыв Попова 21.12: «не видно выполненных задач РОПом» —
// их спрятала общая отсечка «Очистить «Выполнено» у всех»). Чистые функции: разбор ?done=, SQL-окно и то же правило
// для моков — чтобы сервер и dev-моки считали одинаково (тест — scripts/assert-tasker-done-window.ts).
import { TASKER_DONE_DAYS, type TaskerTask } from './types';

/** ?done= → число дней из разрешённых, иначе undefined (обычная доска с отсечкой). */
export function parseDoneDays(v: string | null | undefined): number | undefined {
  return (TASKER_DONE_DAYS as readonly number[]).find(n => String(n) === String(v ?? '').trim());
}

/**
 * SQL-условие: открытые — все; закрытые (closed_at, либо итог у не-сделки — у сделки итог ставится к сроку и без
 * закрытия) — только закрытые или замеренные за N дней. Отсечка «Очистить «Выполнено»» при этом не применяется.
 */
export function boardDoneWindowSql(days: number, params: unknown[]): string {
  params.push(days);
  const n = `make_interval(days => $${params.length}::int)`;
  return `(NOT (t.closed_at IS NOT NULL OR (t.verdict IS NOT NULL AND t.kind IS DISTINCT FROM 'deal'))
    OR coalesce(t.closed_at, t.measured_at) > now() - ${n})`;
}

/** То же правило для моков и проверок: задача остаётся на доске при выбранном окне. */
export function inDoneWindow(t: Pick<TaskerTask, 'closedAt' | 'verdict' | 'kind' | 'measuredAt'>, days: number, now = Date.now()): boolean {
  const closed = !!t.closedAt || (!!t.verdict && t.kind !== 'deal');
  if (!closed) return true;
  const at = t.closedAt ?? t.measuredAt;
  return !!at && Date.parse(at) > now - days * 86_400_000;
}

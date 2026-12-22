// Автопереоткрытие «Практики»/«Теории», закрытых прямо в Битриксе без отчёта (решение владельца 11.12) — чистая часть:
// кого переоткрыть сейчас, кого пропустить и почему. Без БД и Битрикса — проверяется в scripts/assert-tasker-reopen.ts.

/** Задачи, закрытые раньше, не трогаем (с 01.12 — список из 6 задач, который владелец велел вернуть в работу). */
export const REOPEN_SINCE_ISO = '2026-12-01T00:00:00+03:00';
/** Защита от петли: не чаще раза в 30 минут на задачу… */
export const REOPEN_MIN_GAP_MS = 30 * 60_000;
/** …и не больше трёх автопереоткрытий на задачу. Дальше задача остаётся закрытой с красной меткой «без отчёта». */
export const REOPEN_MAX_PER_TASK = 3;

export interface ReopenCandidate { id: number; closedAt: string }
/** История автопереоткрытий задачи (по outbox: op 'status' с reason 'no_report'). */
export interface ReopenHistory { count: number; lastAt: string | null }

export type ReopenDecision =
  | { id: number; action: 'reopen'; attempt: number; last: boolean }
  | { id: number; action: 'skip'; reason: 'too_soon' | 'limit' | 'too_old' };

export function planReopen(cands: ReopenCandidate[], history: Map<number, ReopenHistory>, now = Date.now()): ReopenDecision[] {
  const since = Date.parse(REOPEN_SINCE_ISO);
  return cands.map((c): ReopenDecision => {
    if (Date.parse(c.closedAt) < since) return { id: c.id, action: 'skip', reason: 'too_old' };
    const h = history.get(c.id) ?? { count: 0, lastAt: null };
    if (h.count >= REOPEN_MAX_PER_TASK) return { id: c.id, action: 'skip', reason: 'limit' };
    if (h.lastAt && now - Date.parse(h.lastAt) < REOPEN_MIN_GAP_MS) return { id: c.id, action: 'skip', reason: 'too_soon' };
    const attempt = h.count + 1;
    return { id: c.id, action: 'reopen', attempt, last: attempt === REOPEN_MAX_PER_TASK };
  });
}

/** Комментарий в задачу Битрикса (BB-коды). На последнем автопереоткрытии — что дальше задачу возвращать не будем. */
export function reopenComment(taskUrl: string, last: boolean, kind: 'report' | 'address' = 'report'): string {
  if (kind === 'address') return [
    '[B]Задача возвращена в работу[/B]: её закрыли в Битриксе без адреса объекта.',
    `Адрес объекта нужен для объектной цены. Закрыть задачу может менеджер или его РОП через Монолитику — кнопкой «Завершить» с адресом: [url=${taskUrl}]открыть задачу[/url]. «Париж» — самовывоз, не объект.`,
    last ? 'Если её снова закроют здесь, без адреса, она останется закрытой, а задача отделу «Газобетон» не появится.' : 'Спасибо!',
  ].join('\n');
  return [
    '[B]Задача возвращена в работу[/B]: её закрыли в Битриксе без отчёта «Что сделано».',
    `Закрыть задачу можно только через Монолитику — кнопкой «Завершить» (или «Сдать на проверку») с коротким отчётом: [url=${taskUrl}]открыть задачу[/url].`,
    last ? 'Если её снова закроют здесь, без отчёта, она останется закрытой с отметкой «закрыта без отчёта».' : 'Спасибо!',
  ].join('\n');
}

/** Замеренная задача (есть итог) закрыта без отчёта: переоткрывать нельзя — «Завершить» после итога замера запрещено,
 *  задача застряла бы открытой. Один раз просим дописать отчёт кнопкой «Написать отчёт» (14.12, задача 278). */
export function measuredNoReportComment(taskUrl: string): string {
  return [
    '[B]Задача закрыта без отчёта «Что сделано».[/B]',
    `Замер по ней уже прошёл, поэтому в работу её не возвращаем. Допишите, пожалуйста, отчёт в Монолитике — кнопка «Написать отчёт»: [url=${taskUrl}]открыть задачу[/url].`,
  ].join('\n');
}

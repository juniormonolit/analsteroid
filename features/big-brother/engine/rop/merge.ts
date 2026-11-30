// «День РОПа» — склейка «комментарий + действие» по одной задаче (собрание 30.11, ТЗ tz/2026-11-30_big-brother.md, п. 2).
// Чистая функция без БД — проверка: scripts/assert-rop-day-merge.ts.
import type { RopDayItem } from './types';

/** Окно склейки «комментарий + действие» по одной задаче (собрание 30.11: «в ту же минуту»; берём с запасом). */
export const COMMENT_MERGE_MS = 2 * 60_000;

/** Служебные поля события до склейки: комментарий и его текст; подпись для разбивки «прочих действий». */
export interface Draft extends RopDayItem { comment?: { text: string | null }; part?: string }

/**
 * Комментарий и действие по одной задаче от одного человека в пределах COMMENT_MERGE_MS — одно событие: комментарий
 * пропадает, его текст — в подробностях действия. Пара — ближайшее по времени НЕкомментарий-событие той же задачи.
 * Комментарии без пары остаются как есть. list — события ОДНОГО человека.
 */
export function mergeComments(list: Draft[]): Draft[] {
  const byTask = new Map<string, Draft[]>();
  for (const it of list) if (it.taskId && !it.comment) {
    const a = byTask.get(it.taskId) ?? [];
    a.push(it);
    byTask.set(it.taskId, a);
  }
  const drop = new Set<Draft>();
  const texts = new Map<Draft, string[]>();
  for (const c of list) {
    if (!c.comment || !c.taskId) continue;
    const t = Date.parse(c.at);
    let best: Draft | null = null, bestD = Infinity;
    for (const a of byTask.get(c.taskId) ?? []) {
      const d = Math.abs(Date.parse(a.at) - t);
      if (d <= COMMENT_MERGE_MS && d < bestD) { best = a; bestD = d; }
    }
    if (!best) continue;
    drop.add(c);
    const arr = texts.get(best) ?? [];
    arr.push(c.comment.text ?? '');
    texts.set(best, arr);
  }
  if (!drop.size) return list;
  const out: Draft[] = [];
  for (const it of list) {
    if (drop.has(it)) continue;
    const add = texts.get(it);
    if (!add) { out.push(it); continue; }
    const shown = add.filter(Boolean);
    // Текст старых событий (до 30.11 журнал его не хранил) неизвестен — честно: «с комментарием».
    const quote = shown.length ? `«${shown.join(' / ')}»` : 'с комментарием';
    out.push({ ...it, title: `${it.title}: ${quote}` });
  }
  return out;
}

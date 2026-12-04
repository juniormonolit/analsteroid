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

/** Окно пакета однотипных событий по РАЗНЫМ задачам (собрание 03.12 п. 1: «схлопнуть подобные с подобными»). */
export const RUN_MS = 2 * 60_000;
/** Не склеиваются: у каждого свой смысл и длительность. */
const NO_FOLD = new Set(['meeting', 'gathering', 'calls']);

/** Строка ленты после склейки: первое событие пачки + вся пачка (runOf, если в ней больше одного). */
export interface FoldedItem extends RopDayItem { runOf?: RopDayItem[] }

/**
 * Склейка подряд идущих однотипных событий (собрание 03.12, пп. 1 и 4) — для вида «по времени»:
 *  - то же событие по той же задаче подряд (тот же вид, подпись и задача) — в одну строку при любом разрыве
 *    («смотрел 4 раза, 09:10–09:40»);
 *  - тот же вид и подпись по разным задачам, каждое не дальше RUN_MS от предыдущего — пакет («Поставил ×19 · 09:01»).
 * Подряд — значит без других событий между ними. Счётчики итога дня считаются по событиям, не по строкам.
 */
export function foldRuns(list: RopDayItem[]): FoldedItem[] {
  const out: FoldedItem[] = [];
  let run: RopDayItem[] = [];
  const flush = () => {
    if (!run.length) return;
    out.push(run.length > 1 ? { ...run[0], key: `run:${run[0].key}`, runOf: run } : run[0]);
    run = [];
  };
  for (const it of list) {
    const prev = run[run.length - 1];
    const same = !!prev && !NO_FOLD.has(it.kind) && prev.kind === it.kind && prev.title === it.title
      && prev.service === it.service && prev.via === it.via;
    const sameTask = same && !!it.taskId && run.every(x => x.taskId === it.taskId);
    const packet = same && Date.parse(it.at) - Date.parse(prev.at) <= RUN_MS;
    if (!sameTask && !packet) flush();
    run.push(it);
  }
  flush();
  return out;
}

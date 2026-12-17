// Задачи по сделке в окне задачи БЧ (жалоба Осипова 15.12, задача 173723: «не подсосались задачи из сделки»).
// Доска берёт их из индекса связанных (enrich.ts, изменённые за 14 дней) — старые задачи сделки туда не попадают.
// Окно при открытии получает ВСЕ задачи сделки живым запросом (taskDetails.ts, тот же запрос, что и описания для сводки)
// и дополняет ими список с доски. Чистая функция — без БД и сети, её проверяет npm run test:big-related.
import type { BigRelatedTask } from './types';

/** Список с доски (индекс) + живой список окна: по id без повторов, живое свежее перекрывает индекс; свежие сверху
 *  (по дате изменения, без даты — в конце, затем по id убыванию). live === undefined — ответа ещё нет, только индекс. */
export function mergeRelated(index: readonly BigRelatedTask[], live?: readonly BigRelatedTask[] | null): BigRelatedTask[] {
  const by = new Map<number, BigRelatedTask>();
  for (const r of index) by.set(r.id, r);
  for (const r of live ?? []) by.set(r.id, { ...by.get(r.id), ...r });
  const ts = (r: BigRelatedTask) => (r.changedAt ? Date.parse(r.changedAt) : -Infinity);
  return [...by.values()].sort((a, b) => ts(b) - ts(a) || b.id - a.id);
}

/** Сделки, к которым привязана задача Битрикса (UF_CRM_TASK → D_<id>) — проверка «задача по этой сделке» (Задачник, 17.12). */
export const dealsOfTask = (t: { ufCrmTask?: unknown[] | null }): Set<number> =>
  new Set((t.ufCrmTask ?? []).map(x => Number(/^D_(\d+)$/.exec(String(x))?.[1])).filter(n => n > 0));

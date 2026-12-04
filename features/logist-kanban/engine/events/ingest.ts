// Обработка событий исходящего вебхука Битрикса (ONTASKADD / ONTASKUPDATE / ONTASKCOMMENTADD) в фоне.
//
// Битрикс шлёт только ID задачи и без повторов, а события идут по ВСЕМ задачам портала (~5 тыс. в день). Поэтому:
//  1. Разбор тела — чистая функция (taskEventFromBody), ответ Битриксу сразу.
//  2. Очередь в памяти: события одной задачи за 2 с склеиваются (Битрикс шлёт пачку UPDATE на одно сохранение).
//  3. Чужие задачи отсеиваются без REST: задача в нашем журнале — наша; иначе проект по копии
//     sa.bitrix_task_current (лаг ≤5 мин) — не из 29 проектов → мимо. Копии ещё нет (новая задача) — tasks.task.get.
//  4. tasks.task.get → снимок → журнал (переход относительно прошлого наблюдения) → хук сброса снимка доски.
//     Комментарий/сообщение — ещё и перечитать чат этой задачи.
// Процесс один на инстанс; потеря очереди при рестарте закрывается опросом и потоком payload_raw.
import { fetchTask } from './bitrix';
import { groupFromCopy, isKnownTask, logistGroupIds } from './repo';
import { applySnapshot, refreshChats } from './sync';

export { taskEventFromBody, type TaskEventName } from './body';
import type { TaskEventName } from './body';

// ── очередь ───────────────────────────────────────────────────────────────────────────────
const COALESCE_MS = 2000;
const CONCURRENCY = 3;
const MAX_QUEUE = 2000;

interface Q { pending: Map<number, Set<TaskEventName>>; timer: NodeJS.Timeout | null; running: number; dropped: number }
const g = globalThis as unknown as { __logistTaskEventQueue?: Q };
const q: Q = (g.__logistTaskEventQueue ??= { pending: new Map(), timer: null, running: 0, dropped: 0 });

/** Поставить событие в очередь (не ждёт обработки, не бросает). */
export function enqueueTaskEvent(taskId: number, event: TaskEventName): void {
  const set = q.pending.get(taskId);
  if (set) set.add(event);
  else if (q.pending.size >= MAX_QUEUE) {
    // шторм событий: опрос и payload_raw подберут пропущенное
    if (q.dropped++ % 100 === 0) console.warn(`[logist-events] очередь переполнена, событие пропущено (всего ${q.dropped})`);
    return;
  } else q.pending.set(taskId, new Set([event]));
  if (!q.timer) q.timer = setTimeout(drain, COALESCE_MS);
}

function drain(): void {
  q.timer = null;
  while (q.running < CONCURRENCY && q.pending.size) {
    const [taskId, events] = q.pending.entries().next().value as [number, Set<TaskEventName>];
    q.pending.delete(taskId);
    q.running++;
    processTaskEvent(taskId, events)
      .catch(e => console.warn(`[logist-events] задача ${taskId}:`, e instanceof Error ? e.message : e))
      .finally(() => { q.running--; if (q.pending.size && !q.timer) q.timer = setTimeout(drain, 0); });
  }
}

/** Обработать события одной задачи. Возвращает, что сделано (для логов/тестов вручную). */
export async function processTaskEvent(taskId: number, events: ReadonlySet<TaskEventName>): Promise<'foreign' | 'gone' | 'recorded' | 'unchanged'> {
  const groups = await logistGroupIds();
  if (!groups.size) return 'foreign';
  if (!(await isKnownTask(taskId))) {
    const g0 = await groupFromCopy(taskId);
    if (g0 !== undefined && (g0 === null || !groups.has(g0))) return 'foreign';
  }
  const snap = await fetchTask(taskId);
  if (!snap) return 'gone';
  if (snap.groupId === null || !groups.has(snap.groupId)) return 'foreign';
  const event = events.has('ONTASKADD') ? 'ONTASKADD' : events.has('ONTASKUPDATE') ? 'ONTASKUPDATE' : [...events][0] ?? null;
  const recorded = await applySnapshot(snap, 'webhook', { event });
  if (events.has('ONTASKCOMMENTADD') || events.has('ONTASKADD')) await refreshChats([snap], 'webhook');
  return recorded ? 'recorded' : 'unchanged';
}

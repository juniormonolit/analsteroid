// «Мои задачи» — синхронизация почти в реальном времени по событиям исходящего вебхука Битрикса (MY_TASKS_SPEC.md,
// «Синхронизация»). Второй потребитель общего приёмника app/api/bitrix/task-events (первый — канбан логистов): тот же
// вебхук, без event.bind; приёмник зовёт enqueueMyTaskEvent ПОСЛЕ ответа Битриксу и после очереди логистов — их
// обработку это не задевает (своя очередь, свои ошибки ловятся здесь).
//
//  • очередь в памяти, склейка за COALESCE_MS: события пачкой → один tasks.task.list по списку id (≤ 50 задач на запрос)
//    вместо tasks.task.get на каждую — ~5 тыс. событий в день укладываются в сотни запросов;
//  • ONTASKCOMMENTADD без других событий — без REST: только last_comment_at (движение задачи);
//  • ONTASKDELETE — задача, которой нет в ответе, помечается удалённой (копия Roan удаления не видит вовсе);
//  • REST — через общий лимитер (lib/bitrix/restLimiter.ts), при QUERY_LIMIT_EXCEEDED пачка возвращается в очередь;
//  • очередь теряется при рестарте — догон тиком из sa.bitrix_task_payload_raw (lib/jobs/myTasksSync.ts).
// Работает там же, где фоновые задачи: прод с ключом myTasksSync (или без рубильника), локально — RUN_JOBS_LOCALLY=1.
import { bx } from '@/lib/bitrix/notify';
import { isQueryLimit, restSlot } from '@/lib/bitrix/restLimiter';
import { idsParams, myTasksSyncEnabled, PAGE, parsePage, splitBatch, type MyTaskEvent } from './syncCore';
import { markDeleted, touchComments, undefinedTable, writeTasks } from './store';

export type { MyTaskEvent };

const COALESCE_MS = 3000;
const MAX_QUEUE = 5000;
const SCHEMA_PAUSE_MS = 10 * 60_000;

interface Q { pending: Map<number, Set<MyTaskEvent>>; timer: NodeJS.Timeout | null; running: boolean; dropped: number; schemaMissingAt: number; done: number }
const g = globalThis as unknown as { __myTasksEventQueue?: Q };
const q: Q = (g.__myTasksEventQueue ??= { pending: new Map(), timer: null, running: false, dropped: 0, schemaMissingAt: 0, done: 0 });

/** Поставить событие в очередь (не ждёт, не бросает). */
export function enqueueMyTaskEvent(taskId: number, event: MyTaskEvent): void {
  if (!Number.isInteger(taskId) || taskId <= 0 || !myTasksSyncEnabled(process.env)) return;
  if (Date.now() - q.schemaMissingAt < SCHEMA_PAUSE_MS) return;
  const set = q.pending.get(taskId);
  if (set) set.add(event);
  else if (q.pending.size >= MAX_QUEUE) {
    if (q.dropped++ % 100 === 0) console.warn(`[my-tasks-events] очередь переполнена, событие пропущено (всего ${q.dropped}) — подберёт догон`);
    return;
  } else q.pending.set(taskId, new Set([event]));
  schedule(COALESCE_MS);
}

function schedule(ms: number) {
  if (!q.timer && !q.running) q.timer = setTimeout(() => { q.timer = null; void drain(); }, ms);
}

/** Сколько ждёт в очереди (для логов тика). */
export const queueSize = () => q.pending.size;

type ListCall = (params: Record<string, unknown>) => Promise<unknown>;
const realList: ListCall = async params => {
  const w = (process.env.BITRIX_WEBHOOK_URL ?? '').replace(/\/+$/, '');
  if (!w) throw new Error('Не задан BITRIX_WEBHOOK_URL');
  return (await bx(w, 'tasks.task.list', params) as { result?: unknown }).result;
};

/** Обработать одну пачку (≤ 50 задач). Возвращает, сколько записано. Бросает при ошибке REST/БД — пачку вернут в очередь. */
export async function processBatch(batch: [number, Set<MyTaskEvent>][], list: ListCall = realList): Promise<number> {
  const { fetch, commentOnly, deleted } = splitBatch(batch);
  if (commentOnly.length) await touchComments(commentOnly);
  if (!fetch.length) return 0;
  await restSlot();
  const tasks = parsePage(await list(idsParams(fetch)));
  await writeTasks(tasks);
  const got = new Set(tasks.map(t => t.taskId));
  const gone = fetch.filter(id => deleted.has(id) && !got.has(id));
  if (gone.length) await markDeleted(gone);
  return tasks.length;
}

async function drain(): Promise<void> {
  if (q.running) return;
  q.running = true;
  try {
    while (q.pending.size) {
      const batch: [number, Set<MyTaskEvent>][] = [];
      for (const [id, ev] of q.pending) { batch.push([id, ev]); if (batch.length >= PAGE) break; }
      for (const [id] of batch) q.pending.delete(id);
      try {
        q.done += await processBatch(batch);
      } catch (e) {
        if (undefinedTable(e)) {
          q.schemaMissingAt = Date.now();
          q.pending.clear();
          console.warn('[my-tasks-events] миграция 336 не накатана — события пропускаю 10 мин');
          return;
        }
        // Лимит или сбой Битрикса — вернуть пачку (новые события по тем же задачам сольются) и попробовать позже.
        for (const [id, ev] of batch) { const cur = q.pending.get(id); if (cur) ev.forEach(x => cur.add(x)); else q.pending.set(id, ev); }
        console.warn(`[my-tasks-events] пачка ${batch.length} отложена: ${isQueryLimit(e) ? 'QUERY_LIMIT_EXCEEDED' : e instanceof Error ? e.message.slice(0, 200) : 'ошибка'}`);
        q.running = false;
        q.timer = setTimeout(() => { q.timer = null; void drain(); }, 30_000);
        return;
      }
    }
  } finally {
    q.running = false;
  }
}

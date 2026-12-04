// Хук «задача изменилась» — для сброса снимка доски. Снимок делает сессия движка (engine/tasks/*): она
// подписывается здесь, модуль событий ничего не знает о снимке.
//
//   import { onLogistTaskChanged } from '@/features/logist-kanban/engine/events/hooks';
//   onLogistTaskChanged(({ taskId }) => invalidateBoardSnapshot(taskId));
//
// Слушатели живут на globalThis: в dev модули перезагружаются, подписка не должна теряться или дублироваться
// (повторная подписка той же функции — no-op). Ошибка слушателя не мешает остальным и не роняет приёмник.

export interface LogistTaskChange {
  taskId: number;
  groupId: number | null;
  /** что изменилось: статус/исполнитель (строка журнала), чат, или просто «перечитать» */
  kind: 'transition' | 'chat' | 'touch';
  source: 'webhook' | 'payload_raw' | 'poll' | 'action';
}
export type LogistTaskListener = (c: LogistTaskChange) => void | Promise<void>;

const g = globalThis as unknown as { __logistTaskListeners?: Set<LogistTaskListener> };
const listeners: Set<LogistTaskListener> = (g.__logistTaskListeners ??= new Set());

/** Подписаться; возвращает отписку. */
export function onLogistTaskChanged(fn: LogistTaskListener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Оповестить подписчиков (не бросает). */
export async function notifyLogistTaskChanged(c: LogistTaskChange): Promise<void> {
  for (const fn of [...listeners]) {
    try {
      await fn(c);
    } catch (e) {
      console.warn('[logist-events] слушатель изменений задачи упал:', e instanceof Error ? e.message : e);
    }
  }
}

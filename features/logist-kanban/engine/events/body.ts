// Разбор тела события исходящего вебхука Битрикса по задачам — чистая функция.
export type TaskEventName = 'ONTASKADD' | 'ONTASKUPDATE' | 'ONTASKCOMMENTADD' | 'ONTASKDELETE';
const EVENTS = new Set<string>(['ONTASKADD', 'ONTASKUPDATE', 'ONTASKCOMMENTADD', 'ONTASKDELETE']);

/**
 * Тело события (form-data плоскими ключами data[FIELDS_AFTER][ID] или JSON) → { event, taskId }.
 * Задачи: FIELDS_AFTER.ID; комментарий: FIELDS_AFTER.TASK_ID (ID там — id комментария, в новой карточке 0).
 */
export function taskEventFromBody(data: Record<string, unknown>): { event: TaskEventName; taskId: number } | null {
  const event = String(data.event ?? '').toUpperCase();
  if (!EVENTS.has(event)) return null;
  const d = (data.data && typeof data.data === 'object' ? data.data : {}) as Record<string, unknown>;
  const after = (d.FIELDS_AFTER && typeof d.FIELDS_AFTER === 'object' ? d.FIELDS_AFTER : {}) as Record<string, unknown>;
  const before = (d.FIELDS_BEFORE && typeof d.FIELDS_BEFORE === 'object' ? d.FIELDS_BEFORE : {}) as Record<string, unknown>;
  const flat = (side: string, key: string) => data[`data[${side}][${key}]`];
  const raw = event === 'ONTASKCOMMENTADD'
    ? after.TASK_ID ?? flat('FIELDS_AFTER', 'TASK_ID') ?? before.TASK_ID ?? flat('FIELDS_BEFORE', 'TASK_ID')
    : after.ID ?? flat('FIELDS_AFTER', 'ID') ?? before.ID ?? flat('FIELDS_BEFORE', 'ID');
  const taskId = Number(raw);
  if (!Number.isInteger(taskId) || taskId <= 0) return null;
  return { event: event as TaskEventName, taskId };
}

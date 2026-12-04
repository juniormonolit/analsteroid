// Общие для доски и окна задачи повторки: подписи статусов задачи и «закрыта без ответа» (ТЗ 03.12, п. 5).
import type { RepeatTask } from '../engine/tasks';
import type { TaskNote } from '../engine/taskNotes';
import type { KanbanCard } from '../engine/board';

export const TASK_STATE: Record<RepeatTask['state'], { label: string; bg: string; fg: string }> = {
  unread: { label: 'не просмотрена', bg: '#f4cccc', fg: '#990000' },
  pending: { label: 'не начата', bg: '#efefef', fg: '#434343' },
  in_progress: { label: 'в работе', bg: '#cfe2f3', fg: '#0b5394' },
  control: { label: 'ждёт контроля', bg: '#fce5cd', fg: '#b45f06' },
  done: { label: 'принята', bg: '#d9ead3', fg: '#38761d' },
  deferred: { label: 'отложена', bg: '#efefef', fg: '#666666' },
};

export const dealUrl = (id: number) => `https://td.monolit-crm.ru/crm/deal/details/${id}/`;

/** «Закрыта без ответа» (Осипов 03.12: «может как-то красоваться: закрыта без ответа — звони, спрашивай»): задача сдана
 *  (ждёт контроля или принята), а после постановки в чате нет ни одного сообщения исполнителя.
 *  На доске — по последнему комментарию исполнителя (task-notes): пока комментарии не загрузились — null (не знаем).
 *  В окне — по ленте чата целиком (authorIds сообщений после постановки). */
export function noReplyOf(card: KanbanCard, src: { note: TaskNote | null; loaded: boolean } | { authors: { id: string; at: string }[] }): boolean | null {
  const t = card.task;
  if (!t || (t.state !== 'control' && t.state !== 'done')) return false;
  if ('authors' in src) return !src.authors.some(a => a.id === t.responsibleId && a.at >= t.createdAt);
  if (!src.loaded) return null;
  const n = src.note;
  return !(n && n.at >= t.createdAt && (!n.authorId || !t.responsibleId || n.authorId === t.responsibleId));
}

/** Текст возврата «звони, спрашивай» — публичный шаблон «Дозванивайся» (миграция 315); нет таблицы — этот запасной. */
export const REDIAL_TEMPLATE = 'Дозванивайся';
export const REDIAL_FALLBACK = 'Задача закрыта без ответа: дозванивайся. Сделай звонок, спроси, что строит и когда закупка, и напиши итог в чат задачи.';

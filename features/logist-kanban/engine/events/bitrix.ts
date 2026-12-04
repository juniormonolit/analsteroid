// Чтение задач и чатов из Битрикса для модуля событий. Только нужные поля: без TITLE/DESCRIPTION
// (там адреса и телефоны клиентов), тексты сообщений чата не сохраняются и не логируются.
import { bx } from '@/lib/bitrix/notify';
import { bxBatch, taskWebhook, type BatchCmd } from '@/features/big-deals-kanban/engine/rest';
import type { TaskSnapshot } from './contract';
import { parseBxTask } from './snapshot';
import type { ChatMessageMeta } from './chat';

export const TASK_SELECT = [
  'ID', 'GROUP_ID', 'STATUS', 'REAL_STATUS', 'RESPONSIBLE_ID', 'CREATED_BY', 'CREATED_DATE', 'CHANGED_BY', 'CHANGED_DATE',
  'STATUS_CHANGED_BY', 'STATUS_CHANGED_DATE', 'CLOSED_DATE', 'CHAT_ID',
];

/** Одна задача (tasks.task.get). Нет задачи / нет доступа — null. */
export async function fetchTask(taskId: number): Promise<TaskSnapshot | null> {
  try {
    const body = await bx(taskWebhook(), 'tasks.task.get', { taskId, select: TASK_SELECT }) as { result?: { task?: Record<string, unknown> } };
    return parseBxTask(body.result?.task ?? null, taskId);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // удалённая/недоступная задача — не ошибка приёмника
    if (/not found|не найден|access|доступ|TASK_NOT_FOUND|ERROR_CORE/i.test(msg)) return null;
    throw e;
  }
}

type ListOut = { tasks?: Record<string, unknown>[] };

/** Задачи по фильтру tasks.task.list, все страницы (первая — чтобы узнать total, остальные — batch). */
async function listAll(filter: Record<string, unknown>): Promise<TaskSnapshot[]> {
  const webhook = taskWebhook();
  const first = await bx(webhook, 'tasks.task.list', { filter, select: TASK_SELECT, order: { ID: 'asc' }, start: 0 }) as
    { result?: ListOut; total?: number };
  const rows = [...(first.result?.tasks ?? [])];
  const total = Number(first.total ?? rows.length);
  const cmds: Record<string, BatchCmd> = {};
  for (let start = 50; start < total && start < 5000; start += 50) {
    cmds[`p${start}`] = { method: 'tasks.task.list', params: { filter, select: TASK_SELECT, order: { ID: 'asc' }, start } };
  }
  if (Object.keys(cmds).length) {
    const out = await bxBatch<ListOut>(webhook, cmds);
    for (const v of Object.values(out.result)) rows.push(...(v?.tasks ?? []));
  }
  return rows.map(r => parseBxTask(r)).filter((x): x is TaskSnapshot => !!x);
}

/** Незакрытые задачи проектов (1,2,3,4,6 — «ждёт контроля» тоже: из неё бывает возврат/приёмка). ≈130 штук, 3 запроса. */
export function listOpenTasks(groupIds: readonly number[]): Promise<TaskSnapshot[]> {
  if (!groupIds.length) return Promise.resolve([]);
  return listAll({ GROUP_ID: [...groupIds], REAL_STATUS: [1, 2, 3, 4, 6] });
}

/** Задачи по ID (до 50 за команду, одной пачкой batch). */
export async function listTasksByIds(ids: readonly number[]): Promise<TaskSnapshot[]> {
  if (!ids.length) return [];
  const cmds: Record<string, BatchCmd> = {};
  for (let i = 0; i < ids.length; i += 50) {
    cmds[`t${i}`] = { method: 'tasks.task.list', params: { filter: { ID: ids.slice(i, i + 50) }, select: TASK_SELECT } };
  }
  const out = await bxBatch<ListOut>(taskWebhook(), cmds);
  return Object.values(out.result).flatMap(v => v?.tasks ?? []).map(r => parseBxTask(r)).filter((x): x is TaskSnapshot => !!x);
}

interface ImMessage { id: number; author_id: number | string; date: string; text?: string; params?: { FILE_ID?: unknown[] } | unknown[] }

/** Последние сообщения чатов задач (im.dialog.messages.get, 20 последних) → только автор/время/«есть содержимое». */
export async function fetchChatsMeta(chatIds: readonly number[]): Promise<Map<number, ChatMessageMeta[] | null>> {
  const out = new Map<number, ChatMessageMeta[] | null>();
  if (!chatIds.length) return out;
  const cmds: Record<string, BatchCmd> = {};
  for (const id of chatIds) cmds[`c${id}`] = { method: 'im.dialog.messages.get', params: { DIALOG_ID: `chat${id}`, LIMIT: 20 } };
  const res = await bxBatch<{ messages?: ImMessage[] }>(taskWebhook(), cmds);
  for (const id of chatIds) {
    const v = res.result[`c${id}`];
    if (!v) { out.set(id, null); continue; }
    out.set(id, (v.messages ?? []).map(m => {
      const files = m.params && !Array.isArray(m.params) && Array.isArray(m.params.FILE_ID) ? m.params.FILE_ID.length : 0;
      const text = String(m.text ?? '').replace(/\[[^\]]*\]/g, '').trim();
      return { authorId: Number(m.author_id) || 0, at: new Date(m.date).toISOString(), hasContent: text.length > 0 || files > 0 };
    }));
  }
  return out;
}

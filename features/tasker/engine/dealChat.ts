// Чат задачи по сделке в карточке Задачника (Попов 02.12: «по аналогии карточки больших» — ответ менеджера,
// Принять / Возобновить с комментарием, переписка). Та же лента, что у канбана больших чеков: IM-чат задачи
// (im.dialog.messages.get → BigChatMessage), отправка — task.commentitem.add с AUTHOR_ID нажавшего (в чате автором
// виден он), правка своего — im.message.update ТОКЕНОМ автора (Битрикс даёт править только автору, как в больших).
// Задачи старого вида без чата — комментарии форума (task.commentitem.getlist).
import type { SessionUser } from '@/lib/auth/session';
import type { SessionScope } from '@/lib/org/sessionScope';
import { callAsUser, UserCallUnsure } from '@/lib/bitrix/userTokens';
import { postToTaskChat, read, taskWebhook, writeOnce } from '@/features/repeat-kanban/engine/createDeal';
import { fetchChat, type BigChatMessage } from '@/features/big-deals-kanban/engine/taskDetails';
import { TaskerError } from './config';
import { getTaskRow, type TaskRow } from './repo';
import { canTouchTask } from './patch';

export interface TaskerDealChatResponse {
  messages: BigChatMessage[];
  /** Bitrix id смотрящего — «свои» сообщения в ленте. */
  me: string | null;
  /** Результаты задачи («Результат» Битрикса — менеджер отмечает при завершении), новые — последними. */
  results: { id: number; authorId: string; at: string; text: string }[];
  /** Лента — комментарии старого вида (без IM-чата): правка недоступна. */
  legacy?: boolean;
}

async function rowFor(session: SessionUser, scope: SessionScope, id: number): Promise<TaskRow & { bx: number }> {
  const row = await getTaskRow(id);
  if (!row || !canTouchTask(session, scope, row)) throw new TaskerError('Задача не найдена', 'forbidden', 404);
  const bx = Number(row.bitrix_task_id ?? 0);
  if (!bx) throw new TaskerError('Задача ещё не создана в Битриксе — чата пока нет', 'bitrix', 409);
  return { ...row, bx };
}

async function chatIdOf(bx: number): Promise<number> {
  const r = await read<{ task?: { chatId?: number | string | null } }>('tasks.task.get', { taskId: bx, select: ['ID', 'CHAT_ID'] });
  return Number(r?.task?.chatId) || 0;
}

const strip = (s: string) => s.replace(/\[(\/?)[A-Z]+(=[^\]]*)?\]/gi, '').trim();

export async function readDealChat(session: SessionUser, scope: SessionScope, id: number): Promise<TaskerDealChatResponse> {
  const row = await rowFor(session, scope, id);
  const me = session.bitrixUserId ? String(session.bitrixUserId) : null;
  const chatId = await chatIdOf(row.bx);
  let messages: BigChatMessage[];
  let legacy = false;
  if (chatId) messages = await fetchChat(chatId);
  else {
    legacy = true;
    const list = await read<{ ID: string; AUTHOR_ID: string; AUTHOR_NAME?: string; POST_DATE: string; POST_MESSAGE?: string }[]>(
      'task.commentitem.getlist', { TASKID: row.bx, ORDER: { POST_DATE: 'asc' } }).catch(() => []);
    messages = (list ?? []).map(c => ({
      id: Number(c.ID), authorId: String(c.AUTHOR_ID), author: c.AUTHOR_NAME ?? null, at: new Date(c.POST_DATE).toISOString(),
      text: strip(c.POST_MESSAGE ?? '').slice(0, 3000), bb: (c.POST_MESSAGE ?? '').slice(0, 4000), system: false,
    })).filter(m => m.text);
  }
  // «Результат» задачи (результаты Битрикса) — метод есть не на всех порталах/тарифах: нет — молча без него.
  const raw = await read<{ id?: number | string; createdBy?: number | string; createdAt?: string; text?: string; formattedText?: string }[]>(
    'tasks.task.result.list', { taskId: row.bx }).catch(() => null);
  const results = (Array.isArray(raw) ? raw : [])
    .map(r => ({ id: Number(r.id ?? 0), authorId: String(r.createdBy ?? ''), at: r.createdAt ? new Date(r.createdAt).toISOString() : '', text: strip(String(r.text ?? r.formattedText ?? '')) }))
    .filter(r => r.text)
    .sort((a, b) => a.at.localeCompare(b.at));
  return { messages, me, results, ...(legacy ? { legacy } : {}) };
}

export async function postDealChat(session: SessionUser, scope: SessionScope, id: number, raw: unknown): Promise<void> {
  const row = await rowFor(session, scope, id);
  const text = String((raw as { text?: unknown } | null)?.text ?? '').trim().slice(0, 6000);
  if (!text) throw new TaskerError('Пустое сообщение');
  const me = session.bitrixUserId ? String(session.bitrixUserId) : null;
  // Аккаунт без Bitrix id — от владельца вебхука, имя нажавшего — в тексте.
  const ok = me
    ? await postToTaskChat(row.bx, me, text)
    : Number(await writeOnce<number>(taskWebhook(), 'task.commentitem.add', { TASKID: row.bx, FIELDS: { POST_MESSAGE: `[B]${session.displayName || 'Пользователь Монолитики'}[/B] (из Монолитики):\n${text}` } })) > 0;
  if (!ok) throw new TaskerError('Битрикс не принял сообщение', 'bitrix', 502);
}

/** Правка своего сообщения — только от имени автора (его OAuth-токен), без подмены служебной учёткой. */
export async function editDealChat(session: SessionUser, scope: SessionScope, id: number, raw: unknown): Promise<void> {
  const row = await rowFor(session, scope, id);
  const b = (raw ?? {}) as { messageId?: unknown; text?: unknown };
  const messageId = Number(b.messageId);
  if (!Number.isInteger(messageId) || messageId <= 0) throw new TaskerError('Некорректное сообщение');
  const text = String(b.text ?? '').trim().slice(0, 6000);
  if (!text) throw new TaskerError('Пустое сообщение — удалить его можно в Битриксе');
  const me = session.bitrixUserId ? String(session.bitrixUserId) : null;
  if (!me) throw new TaskerError('Аккаунт не привязан к Битриксу — править сообщения нельзя', 'forbidden', 403);
  const chatId = await chatIdOf(row.bx);
  if (!chatId) throw new TaskerError('У задачи нет чата — сообщение можно исправить только в Битриксе', 'bad_request', 409);
  const known = (await fetchChat(chatId).catch(() => [])).find(m => m.id === messageId);
  if (known && (known.system || known.authorId !== me)) throw new TaskerError('Редактировать можно только свои сообщения', 'forbidden', 403);
  let ok: unknown;
  try {
    ok = await callAsUser(me, 'im.message.update', { MESSAGE_ID: messageId, MESSAGE: text });
  } catch (e) {
    if (e instanceof UserCallUnsure) throw new TaskerError('Битрикс не ответил вовремя — обновите карточку и проверьте сообщение', 'bitrix', 504);
    throw e;
  }
  if (ok === undefined) {
    throw new TaskerError('Битрикс не дал исправить от вашего имени: у приложения Монолитики нет доступа к чатам, истёк вход (откройте Монолитику из Битрикса и повторите) или сообщение не ваше', 'forbidden', 403);
  }
}

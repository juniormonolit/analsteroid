// Сообщение с файлами в чат задачи Битрикса — общий путь канбана повторных и канбана больших чеков.
//
// Задачи нового вида (с чатом): task.commentitem.add кладёт в чат только текст, UF_FORUM_MESSAGE_DOC Битрикс молча
// отбрасывает (18.11 на БЧ, задача 176566; 17.12 на повторке — Коваленко: «при отправке файла из монолитики он в задаче
// отправляет не файл, а слово „Файл“» — пустой текст уходил как POST_MESSAGE «Файлы», вложение терялось). Поэтому:
//  • текст (если есть) — task.commentitem.add от имени нажавшего, как раньше;
//  • файлы — прямо в IM-чат задачи: im.disk.file.commit (CHAT_ID из tasks.task.get, DISK_ID — файлы Диска вебхука,
//    attachments.ts), вебхуком владельца — у РОПов без OAuth-токена от их имени файл не отправить. Подпись
//    «Файл «имя» от …» — по ней лента БЧ читает имена (big-deals-kanban/engine/files.ts namesFromCaption);
//  • Битрикс не принял файл в чат (вебхук — не участник чата) — ссылка на файл через Монолитику
//    (/api/big-deals-kanban/upload, подписанная, пускает с section.repeat_kanban) сообщением от нажавшего;
//  • задача старого вида без чата — файлы, как раньше, вложением комментария; без текста подпись с именами вместо «Файлы».
// Отдельного сообщения «Файлы» без файла больше не бывает.
import { postToTaskChat, read, taskWebhook, writeOnce } from './createDeal';
import { uploadLink } from '@/features/big-deals-kanban/engine/files';

export interface ChatFile { id: number; name: string }
export interface PlannedChatCall { as: 'webhook' | 'chat-comment'; method: string; params: Record<string, unknown> }

export interface TaskMessageInput {
  taskId: number;
  /** Битрикс-id автора; null — аккаунт без привязки: текст уходит от вебхука, имя — в тексте (так умеет только БЧ). */
  authorId: string | null;
  /** Имя автора для подписи файлов и для текста без привязки. */
  authorLabel: string;
  text: string;
  files?: ChatFile[];
  /** Пробный прогон: только план вызовов (record), в Битрикс ничего. */
  dry?: boolean;
  record?: (c: PlannedChatCall) => void;
}

export interface TaskMessageResult {
  text: 'posted' | 'failed' | 'skipped';
  textError?: unknown;
  files: 'none' | 'chat' | 'comment' | 'link' | 'failed';
  /** Хоть что-то ушло вебхуком, а не от имени автора. */
  viaWebhook: boolean;
  warnings: string[];
}

export const CHAT_FILES_LINK_WARNING = 'Битрикс не принял файл в чат задачи напрямую — в чат ушла ссылка на него (откроется через Монолитику).';
export const CHAT_FILES_WARNING = 'Текст ушёл, а файл Битрикс в чат задачи не принял — отправьте его в чате задачи в Битриксе.';
export const CHAT_FILES_ERROR = 'Битрикс не принял файл в чат задачи — попробуйте ещё раз или отправьте его в чате задачи в Битриксе.';

const cleanName = (n: string) => (n || 'файл').replace(/[«»\n]/g, '').slice(0, 200);
const fileWord = (n: number) => (n > 1 ? 'Файлы' : 'Файл');

/** Подпись к файлам: «Файл «a.pdf» от [USER=1]Имя[/USER] (из Монолитики)». */
export function filesCaption(files: ChatFile[], authorId: string | null, authorLabel: string): string {
  const from = authorId ? `[USER=${authorId}]${authorLabel}[/USER]` : authorLabel;
  return `${fileWord(files.length)} ${files.map(f => `«${cleanName(f.name)}»`).join(', ')} от ${from} (из Монолитики)`;
}

/** Чат задачи (задачи нового вида). 0 — чата нет или Битрикс не ответил. */
export async function taskChatId(taskId: number): Promise<number> {
  const r = await read<{ task?: { chatId?: number | string | null } }>('tasks.task.get', { taskId, select: ['ID', 'CHAT_ID'] }).catch(() => null);
  return Number(r?.task?.chatId) || 0;
}

async function postAsWebhook(taskId: number, text: string, files: number[]): Promise<boolean> {
  const r = await writeOnce<number>(taskWebhook(), 'task.commentitem.add', {
    TASKID: taskId, FIELDS: { POST_MESSAGE: text, ...(files.length ? { UF_FORUM_MESSAGE_DOC: files.map(id => `n${id}`) } : {}) },
  });
  return Number(r) > 0;
}

/** Текст и файлы — в чат задачи. Не бросает: что не ушло — в статусах и warnings, решает вызывающий. */
export async function postTaskMessage(input: TaskMessageInput): Promise<TaskMessageResult> {
  const files = input.files ?? [];
  const text = input.text;
  const author = input.authorId;
  const record = input.record ?? (() => {});
  const out: TaskMessageResult = { text: 'skipped', files: files.length ? 'failed' : 'none', viaWebhook: false, warnings: [] };

  let chatId = 0;
  if (files.length && !input.dry) chatId = await taskChatId(input.taskId);
  const chatFiles = chatId ? files : [];
  const commentFiles = chatId ? [] : files;

  if (text.trim() || commentFiles.length) {
    // Без текста (задача без чата) — подпись с именами вместо безымянного «Файлы».
    const raw = text.trim() ? text : filesCaption(commentFiles, author, input.authorLabel);
    const body = author ? raw : `[b]${input.authorLabel}[/b] (из Монолитики):\n${raw}`;
    const ids = commentFiles.map(f => f.id);
    record({ as: 'chat-comment', method: 'task.commentitem.add', params: { TASKID: input.taskId, FIELDS: { AUTHOR_ID: author ?? '(вебхук)', POST_MESSAGE: body, files: ids } } });
    if (input.dry) out.text = 'posted';
    else {
      if (!author) out.viaWebhook = true;
      const ok = await (author ? postToTaskChat(input.taskId, author, body, ids) : postAsWebhook(input.taskId, body, ids))
        .catch(e => { out.textError = e; return false; });
      out.text = ok ? 'posted' : 'failed';
    }
    if (commentFiles.length) out.files = out.text === 'posted' ? 'comment' : 'failed';
  }

  if (chatFiles.length) {
    const caption = filesCaption(chatFiles, author, input.authorLabel);
    const params = { CHAT_ID: chatId, DISK_ID: chatFiles.map(f => f.id), MESSAGE: caption };
    record({ as: 'webhook', method: 'im.disk.file.commit', params });
    out.viaWebhook = true;
    const ok = await writeOnce<unknown>(taskWebhook(), 'im.disk.file.commit', params)
      .then(r => !!r).catch(e => { console.warn(`[task-chat] im.disk.file.commit task=${input.taskId} chat=${chatId}:`, e instanceof Error ? e.message : e); return false; });
    if (ok) out.files = 'chat';
    else {
      // Файл на Диске уже есть, но чат его не взял — ссылка через Монолитику, от имени нажавшего (commentitem ему можно).
      const links = chatFiles.map(f => `[URL=${uploadLink(f.id)}]${cleanName(f.name)}[/URL]`).join('\n');
      const body = `${fileWord(chatFiles.length)} (открыть через Монолитику):\n${links}`;
      record({ as: 'chat-comment', method: 'task.commentitem.add', params: { TASKID: input.taskId, FIELDS: { AUTHOR_ID: author ?? '(вебхук)', POST_MESSAGE: body } } });
      const sent = await (author ? postToTaskChat(input.taskId, author, body) : postAsWebhook(input.taskId, body, []))
        .catch(e => { console.warn('[task-chat] ссылка на файл', e instanceof Error ? e.message : e); return false; });
      out.files = sent ? 'link' : 'failed';
      out.warnings.push(sent ? CHAT_FILES_LINK_WARNING : CHAT_FILES_WARNING);
    }
  }
  return out;
}

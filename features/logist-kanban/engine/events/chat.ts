// Чат задачи → «кто писал последним» без текстов. Чистая функция.
// Менеджер = постановщик задачи БП, логист = исполнитель (решение 04.12: задачи создаёт бизнес-процесс,
// постановщик — менеджер, исполнитель назначен сразу). Системные сообщения (author_id 0) и пустые — не в счёт.
import type { ChatAuthorRole, ChatSummary, TaskSnapshot } from './contract';

/** Чат открытой задачи перечитываем не чаще раза в 30 мин. */
export const CHAT_EVERY_MS = 30 * 60_000;

export interface ChatMessageMeta {
  authorId: number;
  /** ISO */
  at: string;
  /** есть ли в сообщении текст или файл (пустые служебные — нет) */
  hasContent: boolean;
}

export function chatRole(authorId: number, people: { managerIds: readonly number[]; logistIds: readonly number[] }): ChatAuthorRole {
  if (people.logistIds.includes(authorId)) return 'logist';
  if (people.managerIds.includes(authorId)) return 'manager';
  return 'other';
}

export function summarizeChat(
  messages: readonly ChatMessageMeta[],
  people: { managerIds: readonly number[]; logistIds: readonly number[] },
): ChatSummary {
  const human = messages.filter(m => m.authorId > 0 && m.hasContent && Number.isFinite(Date.parse(m.at)))
    .sort((a, b) => a.at.localeCompare(b.at));
  const last = human[human.length - 1] ?? null;
  const lastOf = (role: ChatAuthorRole) => {
    for (let i = human.length - 1; i >= 0; i--) if (chatRole(human[i]!.authorId, people) === role) return human[i]!.at;
    return null;
  };
  const role = last ? chatRole(last.authorId, people) : null;
  return {
    lastMessageAt: last?.at ?? null,
    lastAuthorId: last?.authorId ?? null,
    lastAuthorRole: role,
    lastManagerAt: lastOf('manager'),
    lastLogistAt: lastOf('logist'),
    managerAnswered: role === 'manager',
    logistAnswered: role === 'logist',
  };
}

/** Задачи, у которых пора перечитать чат (чат есть, читали > 30 мин назад или ни разу). Чистая. */
export function chatsDue(
  snaps: readonly TaskSnapshot[], checkedAt: ReadonlyMap<number, string | null>, now: number, every = CHAT_EVERY_MS,
): TaskSnapshot[] {
  return snaps.filter(s => {
    if (!s.chatId) return false;
    const at = checkedAt.get(s.taskId);
    return !at || now - Date.parse(at) >= every;
  });
}

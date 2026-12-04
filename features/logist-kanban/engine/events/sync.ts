// Общие шаги приёмника и опроса: записать наблюдение задачи в журнал, перечитать чаты, оповестить подписчиков.
import type { JournalSource, TaskSnapshot } from './contract';
import { fetchChatsMeta } from './bitrix';
import { summarizeChat } from './chat';
import { notifyLogistTaskChanged } from './hooks';
import { recordSnapshot, saveChatSummary, touchTaskChat } from './repo';

/** Наблюдение задачи → журнал (+ chat_id) → хук сброса снимка. true — записан переход. */
export async function applySnapshot(snap: TaskSnapshot, source: JournalSource, o: { event?: string | null; statusChecked?: boolean } = {}): Promise<boolean> {
  const row = await recordSnapshot(snap, source, { event: o.event });
  await touchTaskChat(snap.taskId, snap.groupId, snap.chatId, !!o.statusChecked);
  if (row) await notifyLogistTaskChanged({ taskId: snap.taskId, groupId: snap.groupId, kind: 'transition', source });
  return !!row;
}

/** Перечитать чаты задач (у кого есть chat_id): «кто писал последним» → logist_task_chat; изменилось — хук. */
export async function refreshChats(snaps: readonly TaskSnapshot[], source: JournalSource): Promise<number> {
  const withChat = snaps.filter(s => s.chatId);
  if (!withChat.length) return 0;
  const metas = await fetchChatsMeta(withChat.map(s => s.chatId!));
  let changed = 0;
  for (const s of withChat) {
    const msgs = metas.get(s.chatId!);
    if (!msgs) continue; // Битрикс не отдал чат — попробуем в следующий раз (checked_at не двигаем)
    const summary = summarizeChat(msgs, {
      managerIds: s.createdBy ? [s.createdBy] : [],
      logistIds: s.responsibleId ? [s.responsibleId] : [],
    });
    if (await saveChatSummary(s.taskId, s.groupId, s.chatId, summary)) {
      changed++;
      await notifyLogistTaskChanged({ taskId: s.taskId, groupId: s.groupId, kind: 'chat', source });
    }
  }
  return changed;
}

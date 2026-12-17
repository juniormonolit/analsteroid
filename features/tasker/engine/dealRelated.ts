// Окно задачи Задачника по сделке — все задачи сделки вкладками, как в окне БЧ (встреча владельца 17.12: открыл задачу
// логисту по «Тротуарная плитка 907 314 ₽» и не увидел ни задачи БЧ, ни «есть дешевле», ни запросов логисту —
// «пускай будет всё в одном»). Только чтение: описание и переписка задачи, писать — в Битриксе.
// Доступ — как у окна БЧ: смотрящий видит САМУ задачу окна (canTouchTask) И читаемая задача привязана к той же сделке
// (UF_CRM_TASK = D_<сделка>) — произвольную задачу по id отсюда не прочитать.
import type { SessionUser } from '@/lib/auth/session';
import type { SessionScope } from '@/lib/org/sessionScope';
import { fetchBigTask } from '@/features/big-deals-kanban/engine/actions';
import { fetchChat, type BigChatMessage, type BxTaskFull } from '@/features/big-deals-kanban/engine/taskDetails';
import { fillFileNames } from '@/features/big-deals-kanban/engine/files';
import { dealsOfTask } from '@/features/big-deals-kanban/engine/related';
import { TaskerError } from './config';
import { dealTaskForViewer } from './dealWindow';

export interface TaskerRelatedData { id: number; chat: BigChatMessage[] | null; description: string; descriptionBb: string }

export async function loadDealRelatedTask(session: SessionUser, scope: SessionScope, taskId: number, relId: number): Promise<TaskerRelatedData> {
  const { dealId } = await dealTaskForViewer(session, scope, taskId);
  const rel = await fetchBigTask<BxTaskFull>(relId, ['DESCRIPTION', 'CHAT_ID']).catch(() => {
    throw new TaskerError('Битрикс не отдал задачу — повторите', 'bitrix', 502);
  });
  if (!rel) throw new TaskerError('Задача не найдена в Битриксе', 'bad_request', 404);
  if (!dealsOfTask(rel).has(dealId)) throw new TaskerError('Задача не по этой сделке', 'forbidden', 403);
  const chat = rel.chatId ? await fetchChat(Number(rel.chatId)).catch(() => null) : null;
  await fillFileNames(chat, session.bitrixUserId).catch(() => {});
  const raw = String(rel.description ?? '');
  return { id: relId, chat, description: raw.replace(/\[[^\]]+\]/g, '').trim().slice(0, 3000), descriptionBb: raw.slice(0, 12000) };
}

// Окно задачи доски ПП/БЧ поверх отчёта (собрание 10.12, п. 1: «нажимаю на БЧ 1 — нельзя перейти посмотреть, что там
// ответили»). Открывается из отметки в строке сделки — в т.ч. закрытые задачи, которых на доске уже нет, поэтому не
// окно доски (ему нужна карточка доски), а то же окно задачи в режиме чтения: шапка, описание, результат, чат.
// Доступ — как у отметки: право action.tasker.assign (роут) + задача из проекта ПП/БЧ, привязана к сделке, чей
// менеджер в зоне смотрящего (sa.deals.current_manager_id, canSeeManager). Произвольную задачу по id не прочитать.
// Битрикс — только чтение (tasks.task.get, im.dialog.messages.get); метаданные — из копии sa.bitrix_task_current.
import { analyticsDb } from '@/lib/db/clients';
import { canSeeManager, type SessionScope } from '@/lib/org/sessionScope';
import { REPEAT_PROJECT_GROUP_ID } from '@/features/repeat-kanban/engine/config';
import { BIG_DEALS_GROUPS, BIG_DEALS_GROUP_IDS, taskUrl } from '@/features/big-deals-kanban/engine/config';
import { fetchBigTask } from '@/features/big-deals-kanban/engine/actions';
import { fetchChat, type BxTaskFull } from '@/features/big-deals-kanban/engine/taskDetails';
import { fillFileNames } from '@/features/big-deals-kanban/engine/files';
import type { TaskerBoardTaskView } from '../types';
import { boardState } from './dealTaskStatus';

export class BoardTaskError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

const stripBb = (s: string) => s.replace(/\[(USER|URL)[^\]]*\]([\s\S]*?)\[\/\1\]/gi, '$2').replace(/\[\/?[a-z]+(=[^\]]*)?\]/gi, '').trim();

export async function boardTaskView(scope: SessionScope, viewerBitrixId: string | null, taskId: number): Promise<TaskerBoardTaskView> {
  if (!Number.isInteger(taskId) || taskId <= 0) throw new BoardTaskError('Некорректная задача', 400);
  const r = await analyticsDb().query<{
    deal_id: string | null; group_id: string; status: number; title: string | null; created_at: Date | null; deadline_at: Date | null;
    closed_at: Date | null; responsible_name: string | null; creator_name: string | null; results: { text?: string; createdAt?: string }[] | null;
    manager_id: string | null;
  }>(
    `SELECT tk.deal_id::text, tk.group_id::text, tk.status, tk.title, tk.created_at, tk.deadline_at, tk.closed_at, tk.responsible_name,
            org.manager_name AS creator_name, tk.results, d.current_manager_id::text AS manager_id
       FROM sa.bitrix_task_current tk
       LEFT JOIN sa.deals d ON d.deal_id = tk.deal_id
       LEFT JOIN LATERAL (SELECT o.manager_name FROM sa.org_resolved_hierarchy o
                           WHERE o.manager_bitrix_user_id = tk.created_by::text LIMIT 1) org ON true
      WHERE tk.task_id = $1 AND tk.group_id = ANY($2::int[]) AND NOT tk.is_deleted
      LIMIT 1`, [taskId, [REPEAT_PROJECT_GROUP_ID, ...BIG_DEALS_GROUP_IDS]]);
  const t = r.rows[0];
  if (!t) throw new BoardTaskError('Задача не найдена среди задач досок ПП/БЧ', 404);
  if (!t.manager_id || !canSeeManager(scope, t.manager_id)) throw new BoardTaskError('Сделка задачи не в вашей зоне', 403);

  const groupId = Number(t.group_id);
  const repeat = groupId === REPEAT_PROJECT_GROUP_ID;
  const results = (Array.isArray(t.results) ? t.results : [])
    .filter(x => x?.text?.trim())
    .map(x => ({ text: stripBb(String(x.text)).slice(0, 4000), at: x.createdAt ? new Date(x.createdAt).toISOString() : null }))
    .sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));

  let descriptionBb: string | null = null;
  let chat: TaskerBoardTaskView['chat'] = null;
  let bitrixError: string | null = null;
  try {
    const bx = await fetchBigTask<BxTaskFull>(taskId, ['DESCRIPTION', 'CHAT_ID']);
    if (bx) {
      descriptionBb = String(bx.description ?? '').slice(0, 12000);
      chat = bx.chatId ? await fetchChat(Number(bx.chatId)).catch(() => null) : null;
      await fillFileNames(chat, viewerBitrixId).catch(() => {});
    } else bitrixError = 'Битрикс не нашёл задачу — показано то, что есть в копии';
  } catch {
    // Текст ошибки REST в лог не пишем целиком — в описании задач бывают ПДн клиентов; достаточно факта.
    console.error('[tasker board-task] bitrix read failed', taskId);
    bitrixError = 'Битрикс сейчас не отдал описание и чат задачи';
  }

  const dealId = t.deal_id ? Number(t.deal_id) : null;
  return {
    id: taskId,
    source: repeat ? 'repeat' : 'big',
    groupName: repeat ? 'Повторные продажи' : BIG_DEALS_GROUPS.find(g => g.id === groupId)?.name ?? 'Большие сделки',
    title: t.title ?? `Задача № ${taskId}`,
    state: boardState(Number(t.status), t.deadline_at ? new Date(t.deadline_at) : null),
    dealId,
    createdAt: t.created_at ? new Date(t.created_at).toISOString() : null,
    deadline: t.deadline_at ? new Date(t.deadline_at).toISOString() : null,
    closedAt: t.closed_at ? new Date(t.closed_at).toISOString() : null,
    creatorName: t.creator_name ?? null,
    executorName: t.responsible_name ?? null,
    url: taskUrl(taskId),
    dealUrl: dealId ? `https://td.monolit-crm.ru/crm/deal/details/${dealId}/` : null,
    results,
    descriptionBb,
    chat,
    me: viewerBitrixId,
    bitrixError,
  };
}

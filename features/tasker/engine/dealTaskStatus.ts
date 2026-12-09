// Отметка «задача уже стоит» в строке сделки (дриллдаун отчёта и все таблицы DealsTable; просьба РОПа 09.12:
// «около сделки отметку, что поставлена задача… кнопка поставить задачу меняется»).
// Один пакетный запрос на видимые сделки, как статусы чатов (/api/deal-chats?dealIds):
//   • Задачник — открытые задачи по сделке (tasker_tasks, kind='deal', тот же OPEN_TASK_SQL, что у «дубля» в форме);
//   • доски — открытые задачи проекта повторных (ПП) и проектов больших сделок (БЧ) по сделке: sa.bitrix_task_current
//     (копия Битрикса, доливается roan-sync — может отставать на минуты; для подсказки «на досках ещё N» хватает,
//     сама доска БЧ читает REST напрямую). Битрикс не трогаем.
// Видимость — как у кнопки «Поставить задачу»: право action.tasker.assign (роут) + менеджер СДЕЛКИ в зоне
// (sa.deals.current_manager_id — та же проверка, что previewDeals). Чужие сделки просто не попадают в ответ.
import { analyticsDb, systemDb } from '@/lib/db/clients';
import { canSeeManager, type SessionScope } from '@/lib/org/sessionScope';
import { REPEAT_PROJECT_GROUP_ID } from '@/features/repeat-kanban/engine/config';
import { BIG_DEALS_GROUP_IDS } from '@/features/big-deals-kanban/engine/config';
import type { TaskerDealTaskMark, TaskerDealTaskStatusResponse } from '../types';
import { OPEN_TASK_SQL } from './repo';

const MAX_IDS = 2000;
/** Открытые статусы задачи Битрикса — как has_task доски повторных (board.ts): всё, кроме 5 «завершена» и 7 «отклонена». */
const BX_OPEN = '(1, 2, 3, 4, 6)';

export function parseDealIds(raw: string | null): number[] {
  return [...new Set((raw ?? '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0))].slice(0, MAX_IDS);
}

export function markState(bitrixStatus: number | null, deadline: Date, now = Date.now()): TaskerDealTaskMark['state'] {
  // 4 «ждёт контроля» у задачи по сделке — менеджер сдал, ждёт приёмки (deriveStatus → review); срок тут уже не упрёк.
  if (bitrixStatus === 4) return 'review';
  return deadline.getTime() < now ? 'overdue' : 'in_progress';
}

export async function dealTaskStatuses(scope: SessionScope, ids: number[]): Promise<TaskerDealTaskStatusResponse> {
  const out: TaskerDealTaskStatusResponse = { tasks: {}, boards: {} };
  if (!ids.length) return out;

  const boardGroups = [REPEAT_PROJECT_GROUP_ID, ...BIG_DEALS_GROUP_IDS];
  const [deals, tasker, boards] = await Promise.all([
    analyticsDb().query<{ deal_id: string; manager_id: string | null }>(
      'SELECT deal_id::text, current_manager_id::text AS manager_id FROM sa.deals WHERE deal_id = ANY($1::bigint[])', [ids]),
    systemDb().query<{ id: string; deal_id: string; deadline: Date; bitrix_status: number | null; executor_name: string | null; manager_name: string | null; n: string }>(
      `SELECT DISTINCT ON (t.deal_id) t.id::text, t.deal_id::text, t.deadline, t.bitrix_status, t.executor_name, t.manager_name,
              count(*) OVER (PARTITION BY t.deal_id)::text AS n
         FROM tasker_tasks t
        WHERE t.kind = 'deal' AND t.deal_id = ANY($1::bigint[]) AND ${OPEN_TASK_SQL}
        ORDER BY t.deal_id, t.id DESC`, [ids]),
    analyticsDb().query<{ deal_id: string; group_id: string; n: string }>(
      `SELECT tk.deal_id::text, tk.group_id::text, count(*)::text AS n
         FROM sa.bitrix_task_current tk
        WHERE tk.deal_id = ANY($1::bigint[]) AND tk.group_id = ANY($2::int[])
          AND NOT tk.is_deleted AND tk.status IN ${BX_OPEN}
        GROUP BY 1, 2`, [ids, boardGroups]),
  ]);

  const visible = new Set(deals.rows.filter(d => !!d.manager_id && canSeeManager(scope, d.manager_id)).map(d => Number(d.deal_id)));
  const now = Date.now();
  for (const r of tasker.rows) {
    const dealId = Number(r.deal_id);
    if (!visible.has(dealId)) continue;
    const deadline = new Date(r.deadline);
    out.tasks[dealId] = {
      taskId: Number(r.id),
      deadline: deadline.toISOString(),
      executorName: r.executor_name ?? r.manager_name ?? null,
      state: markState(r.bitrix_status === null ? null : Number(r.bitrix_status), deadline, now),
      count: Number(r.n),
    };
  }
  for (const r of boards.rows) {
    const dealId = Number(r.deal_id);
    if (!visible.has(dealId)) continue;
    const b = (out.boards[dealId] ??= { repeat: 0, big: 0 });
    if (Number(r.group_id) === REPEAT_PROJECT_GROUP_ID) b.repeat += Number(r.n);
    else b.big += Number(r.n);
  }
  return out;
}

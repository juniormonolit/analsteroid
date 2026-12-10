// Отметка «задача уже стоит» в строке сделки (дриллдаун отчёта и все таблицы DealsTable; просьба РОПа 09.12:
// «около сделки отметку, что поставлена задача… кнопка поставить задачу меняется»).
// Один пакетный запрос на видимые сделки, как статусы чатов (/api/deal-chats?dealIds):
//   • Задачник — открытые задачи по сделке (tasker_tasks, kind='deal', тот же OPEN_TASK_SQL, что у «дубля» в форме);
//   • доски — открытые задачи проекта повторных (ПП) и проектов больших сделок (БЧ) по сделке: sa.bitrix_task_current
//     (копия Битрикса, доливается roan-sync — может отставать на минуты; для подсказки «на досках ещё N» хватает,
//     сама доска БЧ читает REST напрямую). Битрикс не трогаем.
// С 10.12 (просьба РОПа: «показывать, что задача по сделке уже ставилась») — ещё и прошлые: закрытые/отклонённые/
// отменённые задачи Задачника по сделке (последняя + сколько всего) и завершённые задачи досок. Всё тем же пакетом:
// три запроса на таблицу, без N+1.
// Видимость — как у кнопки «Поставить задачу»: право action.tasker.assign (роут) + менеджер СДЕЛКИ в зоне
// (sa.deals.current_manager_id — та же проверка, что previewDeals). Чужие сделки просто не попадают в ответ.
import { analyticsDb, systemDb } from '@/lib/db/clients';
import { canSeeManager, type SessionScope } from '@/lib/org/sessionScope';
import { REPEAT_PROJECT_GROUP_ID } from '@/features/repeat-kanban/engine/config';
import { BIG_DEALS_GROUP_IDS } from '@/features/big-deals-kanban/engine/config';
import type { TaskerDealTaskMark, TaskerDealTaskPast, TaskerDealTaskStatusResponse, TaskerVerdict } from '../types';
import { OPEN_TASK_SQL } from './repo';

const MAX_IDS = 2000;
/** Открытые статусы задачи Битрикса — как has_task доски повторных (board.ts): всё, кроме 5 «завершена» и 7 «отклонена». */
const BX_OPEN = '(1, 2, 3, 4, 6)';
/** Закрытые: 5 «завершена», 7 «отклонена». */
const BX_CLOSED = '(5, 7)';

export function parseDealIds(raw: string | null): number[] {
  return [...new Set((raw ?? '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0))].slice(0, MAX_IDS);
}

export function markState(bitrixStatus: number | null, deadline: Date, now = Date.now()): TaskerDealTaskMark['state'] {
  // 4 «ждёт контроля» у задачи по сделке — менеджер сдал, ждёт приёмки (deriveStatus → review); срок тут уже не упрёк.
  if (bitrixStatus === 4) return 'review';
  return deadline.getTime() < now ? 'overdue' : 'in_progress';
}

export function pastOutcome(cancelledAt: Date | null, bitrixStatus: number | null): TaskerDealTaskPast['last']['outcome'] {
  if (cancelledAt) return 'cancelled';
  return bitrixStatus === 7 ? 'rejected' : 'done';
}

export async function dealTaskStatuses(scope: SessionScope, ids: number[]): Promise<TaskerDealTaskStatusResponse> {
  const out: TaskerDealTaskStatusResponse = { tasks: {}, past: {}, boards: {} };
  if (!ids.length) return out;

  const boardGroups = [REPEAT_PROJECT_GROUP_ID, ...BIG_DEALS_GROUP_IDS];
  const [deals, tasker, past, boards] = await Promise.all([
    analyticsDb().query<{ deal_id: string; manager_id: string | null }>(
      'SELECT deal_id::text, current_manager_id::text AS manager_id FROM sa.deals WHERE deal_id = ANY($1::bigint[])', [ids]),
    systemDb().query<{ id: string; deal_id: string; deadline: Date; bitrix_status: number | null; executor_name: string | null; manager_name: string | null; n: string }>(
      `SELECT DISTINCT ON (t.deal_id) t.id::text, t.deal_id::text, t.deadline, t.bitrix_status, t.executor_name, t.manager_name,
              count(*) OVER (PARTITION BY t.deal_id)::text AS n
         FROM tasker_tasks t
        WHERE t.kind = 'deal' AND t.deal_id = ANY($1::bigint[]) AND ${OPEN_TASK_SQL}
        ORDER BY t.deal_id, t.id DESC`, [ids]),
    // Прошлые: всё, что не открыто (отменены в Монолитике или закрыты/отклонены в Битриксе). Последняя по постановке —
    // DISTINCT ON; сколько всего и какую открыть кликом (последняя неотменённая) — оконными агрегатами.
    systemDb().query<{
      id: string; deal_id: string; created_at: Date; cancelled_at: Date | null; closed_at: Date | null; updated_at: Date;
      bitrix_status: number | null; verdict: TaskerVerdict | null; creator_name: string | null; executor_name: string | null;
      manager_name: string | null; n: string; open_id: string | null;
    }>(
      `SELECT DISTINCT ON (t.deal_id) t.id::text, t.deal_id::text, t.created_at, t.cancelled_at, t.closed_at, t.updated_at,
              t.bitrix_status, t.verdict, t.creator_name, t.executor_name, t.manager_name,
              (count(*) OVER w)::text AS n,
              (max(t.id) FILTER (WHERE t.cancelled_at IS NULL) OVER w)::text AS open_id
         FROM tasker_tasks t
        WHERE t.kind = 'deal' AND t.deal_id = ANY($1::bigint[]) AND NOT (${OPEN_TASK_SQL})
       WINDOW w AS (PARTITION BY t.deal_id)
        ORDER BY t.deal_id, t.created_at DESC, t.id DESC`, [ids]),
    analyticsDb().query<{ deal_id: string; group_id: string; n_open: string; n_closed: string }>(
      `SELECT tk.deal_id::text, tk.group_id::text,
              count(*) FILTER (WHERE tk.status IN ${BX_OPEN})::text AS n_open,
              count(*) FILTER (WHERE tk.status IN ${BX_CLOSED})::text AS n_closed
         FROM sa.bitrix_task_current tk
        WHERE tk.deal_id = ANY($1::bigint[]) AND tk.group_id = ANY($2::int[]) AND NOT tk.is_deleted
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
  for (const r of past.rows) {
    const dealId = Number(r.deal_id);
    if (!visible.has(dealId)) continue;
    const bx = r.bitrix_status === null ? null : Number(r.bitrix_status);
    const ended = r.cancelled_at ?? r.closed_at ?? null;
    out.past[dealId] = {
      count: Number(r.n),
      last: {
        taskId: Number(r.id),
        createdAt: new Date(r.created_at).toISOString(),
        endedAt: ended ? new Date(ended).toISOString() : null,
        outcome: pastOutcome(r.cancelled_at, bx),
        verdict: r.verdict ?? null,
        creatorName: r.creator_name ?? null,
        executorName: r.executor_name ?? r.manager_name ?? null,
      },
      openTaskId: r.open_id ? Number(r.open_id) : null,
    };
  }
  for (const r of boards.rows) {
    const dealId = Number(r.deal_id);
    if (!visible.has(dealId)) continue;
    const open = Number(r.n_open), closed = Number(r.n_closed);
    if (!open && !closed) continue;
    const b = (out.boards[dealId] ??= { repeat: 0, big: 0, repeatClosed: 0, bigClosed: 0 });
    if (Number(r.group_id) === REPEAT_PROJECT_GROUP_ID) { b.repeat += open; b.repeatClosed += closed; }
    else { b.big += open; b.bigClosed += closed; }
  }
  return out;
}

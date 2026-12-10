// Отметка «задача уже стоит» в строке сделки (дриллдаун отчёта и все таблицы DealsTable; просьба РОПа 09.12:
// «около сделки отметку, что поставлена задача… кнопка поставить задачу меняется»).
// Один пакетный запрос на видимые сделки, как статусы чатов (/api/deal-chats?dealIds):
//   • Задачник — открытые задачи по сделке (tasker_tasks, kind='deal', тот же OPEN_TASK_SQL, что у «дубля» в форме);
//   • доски — открытые задачи проекта повторных (ПП) и проектов больших сделок (БЧ) по сделке: sa.bitrix_task_current
//     (копия Битрикса, доливается roan-sync — может отставать на минуты; для подсказки «на досках ещё N» хватает,
//     сама доска БЧ читает REST напрямую). Битрикс не трогаем.
// С 10.12 (просьба РОПа: «показывать, что задача по сделке уже ставилась») — ещё и прошлые: закрытые/отклонённые/
// отменённые задачи Задачника по сделке (последняя + сколько всего) и завершённые задачи досок. Всё тем же пакетом.
// С 10.12 (собрание, п. 1: «каждая отметка — ссылка на свои задачи») — ещё и сами задачи списком (items): одна задача —
// окно сразу, несколько — список. Запросов по-прежнему три (сделки, Задачник, доски), без N+1.
// Видимость — как у кнопки «Поставить задачу»: право action.tasker.assign (роут) + менеджер СДЕЛКИ в зоне
// (sa.deals.current_manager_id — та же проверка, что previewDeals). Чужие сделки просто не попадают в ответ.
import { analyticsDb, systemDb } from '@/lib/db/clients';
import { canSeeManager, type SessionScope } from '@/lib/org/sessionScope';
import { REPEAT_PROJECT_GROUP_ID } from '@/features/repeat-kanban/engine/config';
import { BIG_DEALS_GROUP_IDS } from '@/features/big-deals-kanban/engine/config';
import type { TaskerDealTaskItem, TaskerDealTaskMark, TaskerDealTaskPast, TaskerDealTaskStatusResponse, TaskerVerdict } from '../types';
import { OPEN_TASK_SQL } from './repo';

const MAX_IDS = 2000;
/** Открытые статусы задачи Битрикса — как has_task доски повторных (board.ts): всё, кроме 5 «завершена» и 7 «отклонена». */
const BX_OPEN = '(1, 2, 3, 4, 6)';
/** Закрытые: 5 «завершена», 7 «отклонена». */
const BX_CLOSED = '(5, 7)';
/** Сколько задач на сделку и источник отдаём списком (открытые Задачника — все). */
const LIST_CAP = 30;

/** Состояние задачи доски по статусу Битрикса: 5 — завершена, 7 — отклонена, 4 — ждёт контроля, прочее — в работе/просрочена. */
export function boardState(status: number, deadline: Date | null, now = Date.now()): TaskerDealTaskItem['state'] {
  if (status === 5) return 'done';
  if (status === 7) return 'rejected';
  if (status === 4) return 'review';
  return deadline && deadline.getTime() < now ? 'overdue' : 'in_progress';
}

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
  const out: TaskerDealTaskStatusResponse = { tasks: {}, past: {}, boards: {}, items: {} };
  if (!ids.length) return out;

  const boardGroups = [REPEAT_PROJECT_GROUP_ID, ...BIG_DEALS_GROUP_IDS];
  const [deals, tasker, boards] = await Promise.all([
    analyticsDb().query<{ deal_id: string; manager_id: string | null }>(
      'SELECT deal_id::text, current_manager_id::text AS manager_id FROM sa.deals WHERE deal_id = ANY($1::bigint[])', [ids]),
    // Задачник: все задачи по сделке одним запросом — открытые (тот же OPEN_TASK_SQL, что у «дубля» в форме) целиком,
    // прошлые — последние LIST_CAP; счётчики и «какую прошлую открыть» — оконными агрегатами по всей сделке.
    systemDb().query<{
      id: string; deal_id: string; created_at: Date; deadline: Date; cancelled_at: Date | null; closed_at: Date | null;
      bitrix_status: number | null; verdict: TaskerVerdict | null; creator_name: string | null; executor_name: string | null;
      manager_name: string | null; is_open: boolean; n_past: string; past_open_id: string | null;
    }>(
      `SELECT * FROM (
         SELECT t.id::text, t.deal_id::text, t.created_at, t.deadline, t.cancelled_at, t.closed_at, t.bitrix_status, t.verdict,
                t.creator_name, t.executor_name, t.manager_name, (${OPEN_TASK_SQL}) AS is_open,
                (count(*) FILTER (WHERE NOT (${OPEN_TASK_SQL})) OVER w)::text AS n_past,
                (max(t.id) FILTER (WHERE NOT (${OPEN_TASK_SQL}) AND t.cancelled_at IS NULL) OVER w)::text AS past_open_id,
                row_number() OVER (PARTITION BY t.deal_id, (${OPEN_TASK_SQL}) ORDER BY t.created_at DESC, t.id DESC) AS rn
           FROM tasker_tasks t
          WHERE t.kind = 'deal' AND t.deal_id = ANY($1::bigint[])
         WINDOW w AS (PARTITION BY t.deal_id)
       ) x
       WHERE x.is_open OR x.rn <= ${LIST_CAP}
       ORDER BY x.deal_id, x.created_at DESC, x.id DESC`, [ids]),
    // Доски ПП/БЧ: копия Битрикса (roan-sync, может отставать на минуты). Последние LIST_CAP на сделку и доску;
    // сколько открыто/закрыто — по всей сделке. Кто поставил — имя из оргструктуры по Bitrix id (как история клиента).
    analyticsDb().query<{
      task_id: string; deal_id: string; group_id: string; status: number; title: string | null; created_at: Date | null;
      deadline_at: Date | null; closed_at: Date | null; responsible_name: string | null; creator_name: string | null;
      n_open: string; n_closed: string;
    }>(
      `SELECT * FROM (
         SELECT tk.task_id::text, tk.deal_id::text, tk.group_id::text, tk.status, tk.title, tk.created_at, tk.deadline_at,
                tk.closed_at, tk.responsible_name, org.manager_name AS creator_name,
                (count(*) FILTER (WHERE tk.status IN ${BX_OPEN}) OVER w)::text AS n_open,
                (count(*) FILTER (WHERE tk.status IN ${BX_CLOSED}) OVER w)::text AS n_closed,
                row_number() OVER (PARTITION BY tk.deal_id, tk.group_id = $3 ORDER BY tk.created_at DESC NULLS LAST, tk.task_id DESC) AS rn
           FROM sa.bitrix_task_current tk
           LEFT JOIN LATERAL (SELECT o.manager_name FROM sa.org_resolved_hierarchy o
                               WHERE o.manager_bitrix_user_id = tk.created_by::text LIMIT 1) org ON true
          WHERE tk.deal_id = ANY($1::bigint[]) AND tk.group_id = ANY($2::int[]) AND NOT tk.is_deleted
            AND tk.status IN (1, 2, 3, 4, 5, 6, 7)
         WINDOW w AS (PARTITION BY tk.deal_id, tk.group_id = $3)
       ) x
       WHERE x.rn <= ${LIST_CAP}
       ORDER BY x.deal_id, x.created_at DESC NULLS LAST`, [ids, boardGroups, REPEAT_PROJECT_GROUP_ID]),
  ]);

  const visible = new Set(deals.rows.filter(d => !!d.manager_id && canSeeManager(scope, d.manager_id)).map(d => Number(d.deal_id)));
  const now = Date.now();
  const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
  const push = (dealId: number, it: TaskerDealTaskItem) => (out.items[dealId] ??= []).push(it);

  for (const r of tasker.rows) {
    const dealId = Number(r.deal_id);
    if (!visible.has(dealId)) continue;
    const bx = r.bitrix_status === null ? null : Number(r.bitrix_status);
    const deadline = new Date(r.deadline);
    const executorName = r.executor_name ?? r.manager_name ?? null;
    if (r.is_open) {
      const state = markState(bx, deadline, now);
      push(dealId, { source: 'tasker', taskId: Number(r.id), title: null, createdAt: new Date(r.created_at).toISOString(), endedAt: null,
        deadline: deadline.toISOString(), creatorName: r.creator_name ?? null, executorName, state, verdict: r.verdict ?? null, openable: true });
      // Главная — последняя поставленная открытая (раньше: ORDER BY id DESC); count — сколько всего открытых.
      const cur = out.tasks[dealId];
      if (!cur || Number(r.id) > cur.taskId) {
        out.tasks[dealId] = { taskId: Number(r.id), deadline: deadline.toISOString(), executorName, state, count: (cur?.count ?? 0) + 1 };
      } else cur.count += 1;
      continue;
    }
    const outcome = pastOutcome(r.cancelled_at, bx);
    const ended = r.cancelled_at ?? r.closed_at ?? null;
    push(dealId, { source: 'tasker', taskId: Number(r.id), title: null, createdAt: new Date(r.created_at).toISOString(), endedAt: iso(ended),
      deadline: deadline.toISOString(), creatorName: r.creator_name ?? null, executorName, state: outcome, verdict: r.verdict ?? null,
      openable: !r.cancelled_at });
    // Строки отсортированы «новые сверху» — первая прошлая и есть последняя.
    if (!out.past[dealId]) {
      out.past[dealId] = {
        count: Number(r.n_past),
        last: {
          taskId: Number(r.id), createdAt: new Date(r.created_at).toISOString(), endedAt: iso(ended), outcome,
          verdict: r.verdict ?? null, creatorName: r.creator_name ?? null, executorName,
        },
        openTaskId: r.past_open_id ? Number(r.past_open_id) : null,
      };
    }
  }
  for (const r of boards.rows) {
    const dealId = Number(r.deal_id);
    if (!visible.has(dealId)) continue;
    const repeat = Number(r.group_id) === REPEAT_PROJECT_GROUP_ID;
    const b = (out.boards[dealId] ??= { repeat: 0, big: 0, repeatClosed: 0, bigClosed: 0 });
    // Счётчики оконные — одинаковы во всех строках доски; берём из первой (rn = 1 — самая новая).
    if (repeat && !b.repeat && !b.repeatClosed) { b.repeat = Number(r.n_open); b.repeatClosed = Number(r.n_closed); }
    if (!repeat && !b.big && !b.bigClosed) { b.big = Number(r.n_open); b.bigClosed = Number(r.n_closed); }
    const status = Number(r.status);
    push(dealId, { source: repeat ? 'repeat' : 'big', taskId: Number(r.task_id), title: r.title ?? null,
      createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date(0).toISOString(),
      endedAt: status === 5 || status === 7 ? iso(r.closed_at) : null, deadline: iso(r.deadline_at),
      creatorName: r.creator_name ?? null, executorName: r.responsible_name ?? null,
      state: boardState(status, r.deadline_at ? new Date(r.deadline_at) : null, now), verdict: null, openable: true });
  }
  for (const list of Object.values(out.items)) list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return out;
}

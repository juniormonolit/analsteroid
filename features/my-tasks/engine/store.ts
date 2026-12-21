// Хранилище «Моих задач»: запись задач в public.my_tasks_bx (+ журнал переносов) и состояние синка my_tasks_sync_state.
// Общее для событий вебхука (events.ts) и тика синка (lib/jobs/myTasksSync.ts). Пул БД общий: один коннект на запись,
// SET LOCAL statement_timeout.
import type { PoolClient } from 'pg';
import { systemDb } from '@/lib/db/clients';
import { detectMoves, type PrevRow, type SyncedTask } from './syncCore';

const STATEMENT_TIMEOUT = `'30s'`;
export const undefinedTable = (e: unknown) => String((e as { code?: string })?.code) === '42P01';

export async function inTx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await systemDb().connect();
  try {
    await c.query('BEGIN');
    await c.query(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT}`);
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export async function getState(key: string): Promise<string | null> {
  const r = await systemDb().query<{ value: string | null }>(`SELECT value FROM public.my_tasks_sync_state WHERE key = $1`, [key]);
  return r.rows[0]?.value ?? null;
}
export async function setState(key: string, value: string | null): Promise<void> {
  await systemDb().query(
    `INSERT INTO public.my_tasks_sync_state (key, value, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [key, value]);
}

/** Записать пачку задач: переносы срока → журнал и счётчики, остальное — upsert. Возвращает число переносов. */
export async function writeTasks(tasks: SyncedTask[]): Promise<number> {
  if (!tasks.length) return 0;
  return inTx(async c => {
    const prevRows = await c.query<{ task_id: string; deadline_at: Date | null; deadline_moves: number; deadline_moves_by_executor: number }>(
      `SELECT task_id::text, deadline_at, deadline_moves, deadline_moves_by_executor FROM public.my_tasks_bx WHERE task_id = ANY($1::bigint[])`,
      [tasks.map(t => t.taskId)]);
    const prev = new Map<number, PrevRow>(prevRows.rows.map(r => [Number(r.task_id), {
      deadlineAt: r.deadline_at ? new Date(r.deadline_at).toISOString() : null,
      deadlineMoves: r.deadline_moves, deadlineMovesByExecutor: r.deadline_moves_by_executor,
    }]));
    const moves = detectMoves(tasks, prev);
    const moved = new Map(moves.map(m => [m.taskId, m]));
    if (moves.length) {
      await c.query(
        `INSERT INTO public.my_tasks_deadline_log (task_id, old_deadline, new_deadline, changed_by, responsible_id, by_executor, changed_at)
         SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(task_id bigint, old_deadline timestamptz, new_deadline timestamptz,
                changed_by int, responsible_id int, by_executor boolean, changed_at timestamptz)`,
        [JSON.stringify(moves.map(m => ({
          task_id: m.taskId, old_deadline: m.oldDeadline, new_deadline: m.newDeadline, changed_by: m.changedBy,
          responsible_id: m.responsibleId, by_executor: m.byExecutor, changed_at: m.changedAt,
        })))]);
    }
    const payload = tasks.map(t => ({
      task_id: t.taskId, title: t.title, status: t.status, group_id: t.groupId, group_name: t.groupName,
      responsible_id: t.responsibleId, responsible_name: t.responsibleName, created_by: t.createdBy, creator_name: t.creatorName,
      accomplices: t.accomplices, auditors: t.auditors, deadline_at: t.deadlineAt, created_at: t.createdAt,
      changed_at: t.changedAt, changed_by: t.changedBy, closed_at: t.closedAt, priority: t.priority,
      task_control: t.taskControl, deal_id: t.dealId,
      moves: moved.has(t.taskId) ? 1 : 0, moves_exec: moved.get(t.taskId)?.byExecutor ? 1 : 0,
    }));
    await c.query(
      `INSERT INTO public.my_tasks_bx (task_id, title, status, group_id, group_name, responsible_id, responsible_name, created_by,
              creator_name, accomplices, auditors, deadline_at, created_at, changed_at, changed_by, closed_at, priority, task_control,
              deal_id, deadline_moves, deadline_moves_by_executor, deadline_first, is_deleted, synced_at)
       SELECT x.task_id, x.title, x.status, x.group_id, x.group_name, x.responsible_id, x.responsible_name, x.created_by,
              x.creator_name, ARRAY(SELECT jsonb_array_elements_text(x.accomplices)::int), ARRAY(SELECT jsonb_array_elements_text(x.auditors)::int),
              x.deadline_at, x.created_at, x.changed_at, x.changed_by, x.closed_at, x.priority, x.task_control, x.deal_id,
              x.moves, x.moves_exec, x.deadline_at, false, now()
         FROM jsonb_to_recordset($1::jsonb) AS x(task_id bigint, title text, status smallint, group_id int, group_name text,
              responsible_id int, responsible_name text, created_by int, creator_name text, accomplices jsonb, auditors jsonb,
              deadline_at timestamptz, created_at timestamptz, changed_at timestamptz, changed_by int, closed_at timestamptz,
              priority smallint, task_control boolean, deal_id bigint, moves int, moves_exec int)
       ON CONFLICT (task_id) DO UPDATE SET
         title = EXCLUDED.title, status = EXCLUDED.status, group_id = EXCLUDED.group_id,
         group_name = coalesce(EXCLUDED.group_name, my_tasks_bx.group_name),
         responsible_id = EXCLUDED.responsible_id, responsible_name = coalesce(EXCLUDED.responsible_name, my_tasks_bx.responsible_name),
         created_by = EXCLUDED.created_by, creator_name = coalesce(EXCLUDED.creator_name, my_tasks_bx.creator_name),
         accomplices = EXCLUDED.accomplices, auditors = EXCLUDED.auditors, deadline_at = EXCLUDED.deadline_at,
         created_at = EXCLUDED.created_at, changed_at = EXCLUDED.changed_at, changed_by = EXCLUDED.changed_by,
         closed_at = EXCLUDED.closed_at, priority = EXCLUDED.priority, task_control = EXCLUDED.task_control, deal_id = EXCLUDED.deal_id,
         deadline_moves = my_tasks_bx.deadline_moves + EXCLUDED.deadline_moves,
         deadline_moves_by_executor = my_tasks_bx.deadline_moves_by_executor + EXCLUDED.deadline_moves_by_executor,
         deadline_first = coalesce(my_tasks_bx.deadline_first, EXCLUDED.deadline_first),
         is_deleted = false, synced_at = now()`,
      [JSON.stringify(payload)]);
    return moves.length;
  });
}

/** Пометить задачи удалёнными. */
export async function markDeleted(ids: number[]): Promise<number> {
  if (!ids.length) return 0;
  const r = await systemDb().query(`UPDATE public.my_tasks_bx SET is_deleted = true, synced_at = now() WHERE task_id = ANY($1::bigint[]) AND NOT is_deleted`, [ids]);
  return r.rowCount ?? 0;
}

/** Комментарий в задаче — «движение» без запроса в REST. */
export async function touchComments(ids: number[]): Promise<void> {
  if (!ids.length) return;
  await systemDb().query(`UPDATE public.my_tasks_bx SET last_comment_at = now() WHERE task_id = ANY($1::bigint[])`, [ids]);
}

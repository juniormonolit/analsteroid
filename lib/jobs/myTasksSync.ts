// Полная синхронизация задач Битрикса для «Моих задач» (решение владельца №1, 21.12; MY_TASKS_SPEC.md, «Синхронизация»).
// Пишет только public.my_tasks_bx / my_tasks_deadline_log / my_tasks_sync_state (миграция 336). Битрикс — только чтение,
// основной вебхук (BITRIX_WEBHOOK_URL, владелец портала — видит все задачи).
//
// Тик раз в 3 минуты (instrumentation.ts → scheduleMyTasksSync, ключ myTasksSync в BACKGROUND_JOBS_ALLOW):
//   1) изменённые задачи — tasks.task.list `>=CHANGED_DATE` с водяного знака (− 5 мин запаса), обычно 1 запрос;
//   2) сверка — все id от 1 до последнего диапазонами по 50 (batch = 2500 id за запрос, пауза 2 с). Первая заливка —
//      сразу (днём не больше MAX_DAY_BATCHES за тик, дальше продолжает со своего курсора), потом раз в сутки ночью
//      (20:00–07:00 МСК). Ловит удалённые задачи и всё, что тик пропустил.
// Перенос срока ловится сравнением со строкой в таблице (detectMoves) → журнал + счётчики на задаче.
// Пул БД общий: один коннект на запись, SET LOCAL statement_timeout. Лог — строки [my-tasks-sync].
import type { PoolClient } from 'pg';
import { systemDb } from '@/lib/db/clients';
import { bx } from '@/lib/bitrix/notify';
import { isPoliteHours } from '@/lib/bitrix/dealAddress';
import {
  changedParams, detectMoves, missingInRange, PAGE, parsePage, rangeBatch, RANGES_PER_BATCH,
  type PrevRow, type SyncedTask,
} from '@/features/my-tasks/engine/syncCore';

const OVERLAP_MS = 5 * 60_000;
const MAX_TICK_PAGES = 40;
/** Днём за тик сверка проходит не больше стольких batch (≈ 50 тыс. id), ночью — до конца. */
const MAX_DAY_BATCHES = 20;
const BATCH_PAUSE_MS = 2_000;
const SWEEP_EVERY_MS = 20 * 3600_000;
const STATEMENT_TIMEOUT = `'30s'`;

let running = false;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const undefinedTable = (e: unknown) => String((e as { code?: string })?.code) === '42P01';

function webhook(): string {
  const w = (process.env.BITRIX_WEBHOOK_URL ?? '').replace(/\/+$/, '');
  if (!w) throw new Error('Не задан BITRIX_WEBHOOK_URL');
  return w;
}

async function inTx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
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
async function setState(key: string, value: string | null): Promise<void> {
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

type BatchCall = (cmd: Record<string, string>) => Promise<{ result: Record<string, unknown>; errors: Record<string, unknown> }>;
type ListCall = (params: Record<string, unknown>) => Promise<unknown>;

const realBatch: BatchCall = async cmd => {
  const res = await bx(webhook(), 'batch', { halt: 0, cmd }) as { result?: { result?: Record<string, unknown>; result_error?: Record<string, unknown> } };
  const errs = res.result?.result_error;
  return { result: res.result?.result ?? {}, errors: errs && !Array.isArray(errs) ? errs : {} };
};
const realList: ListCall = async params => (await bx(webhook(), 'tasks.task.list', params) as { result?: unknown }).result;

/** Последний id задачи портала (для границы сверки). */
async function maxTaskId(list: ListCall): Promise<number> {
  const r = await list({ select: ['ID'], order: { ID: 'desc' }, start: 0 }) as { tasks?: { id?: unknown }[] } | null;
  return Number(r?.tasks?.[0]?.id) || 0;
}

/** Изменённые с водяного знака. Возвращает число задач и новый знак (максимальный CHANGED_DATE). */
export async function syncChanged(sinceMs: number, list: ListCall = realList): Promise<{ n: number; moves: number; maxChanged: number | null }> {
  let n = 0, moves = 0, maxChanged: number | null = null;
  for (let page = 0; page < MAX_TICK_PAGES; page++) {
    const tasks = parsePage(await list(changedParams(sinceMs, page * PAGE)));
    moves += await writeTasks(tasks);
    n += tasks.length;
    for (const t of tasks) if (t.changedAt) maxChanged = Math.max(maxChanged ?? 0, Date.parse(t.changedAt));
    if (tasks.length < PAGE) break;
  }
  return { n, moves, maxChanged };
}

/** Один batch сверки с id from: upsert пришедших, пометка удалённых (только в диапазонах, ответивших без ошибки). */
export async function sweepBatch(from: number, call: BatchCall = realBatch): Promise<{ n: number; deleted: number; moves: number }> {
  const cmd = rangeBatch(from);
  const { result, errors } = await call(cmd);
  const all: SyncedTask[] = [];
  const okRanges: number[] = [];
  for (const key of Object.keys(cmd)) {
    if (key in errors || !(key in result)) continue;
    okRanges.push(Number(key.slice(1)));
    all.push(...parsePage(result[key]));
  }
  const moves = await writeTasks(all);
  const toExcl = from + RANGES_PER_BATCH * PAGE;
  const known = await systemDb().query<{ task_id: string }>(
    `SELECT task_id::text FROM public.my_tasks_bx WHERE task_id >= $1 AND task_id < $2 AND NOT is_deleted`, [from, toExcl]);
  const got = new Set(all.map(t => t.taskId));
  const knownIds = known.rows.map(r => Number(r.task_id));
  const gone = okRanges.flatMap(r => missingInRange(knownIds, got, r, r + PAGE));
  if (gone.length) {
    await systemDb().query(`UPDATE public.my_tasks_bx SET is_deleted = true, synced_at = now() WHERE task_id = ANY($1::bigint[])`, [gone]);
  }
  return { n: all.length, deleted: gone.length, moves };
}

export interface MyTasksTickStats { changed: number; moves: number; sweptTo: number | null; sweepDone: boolean; deleted: number }

export async function myTasksSyncTick(now = Date.now()): Promise<MyTasksTickStats | null> {
  if (running) return null;
  running = true;
  try {
    let watermark: string | null;
    try { watermark = await getState('watermark'); } catch (e) {
      if (undefinedTable(e)) { console.warn('[my-tasks-sync] миграция 336 не накатана — пропускаю'); return null; }
      throw e;
    }
    const stats: MyTasksTickStats = { changed: 0, moves: 0, sweptTo: null, sweepDone: false, deleted: 0 };

    // 1) Изменённые. Без знака (первый запуск) — знак = сейчас, остальное принесёт первая сверка.
    if (!watermark) await setState('watermark', new Date(now).toISOString());
    else {
      const r = await syncChanged(Date.parse(watermark) - OVERLAP_MS);
      stats.changed = r.n; stats.moves += r.moves;
      if (r.maxChanged) await setState('watermark', new Date(Math.max(r.maxChanged, Date.parse(watermark))).toISOString());
    }
    await setState('last_tick_ok', new Date().toISOString());

    // 2) Сверка: продолжить начатую, первая — сразу, дальше раз в сутки ночью.
    const [cursorS, lastSweepS] = await Promise.all([getState('sweep_cursor'), getState('last_sweep_at')]);
    const lastSweep = lastSweepS ? Date.parse(lastSweepS) : 0;
    const due = !!cursorS || !lastSweep || (!isPoliteHours(new Date(now)) && now - lastSweep > SWEEP_EVERY_MS);
    if (due) {
      const maxId = await maxTaskId(realList);
      let from = cursorS ? Number(cursorS) : 1;
      const limit = isPoliteHours(new Date(now)) ? MAX_DAY_BATCHES : Infinity;
      for (let b = 0; b < limit && from <= maxId; b++) {
        const r = await sweepBatch(from);
        stats.deleted += r.deleted; stats.moves += r.moves;
        from += RANGES_PER_BATCH * PAGE;
        await setState('sweep_cursor', String(from));
        if (from <= maxId) await sleep(BATCH_PAUSE_MS);
      }
      stats.sweptTo = from;
      if (from > maxId) {
        await setState('sweep_cursor', null);
        await setState('last_sweep_at', new Date().toISOString());
        stats.sweepDone = true;
      }
    }
    console.log(`[my-tasks-sync] изменено ${stats.changed}, переносов ${stats.moves}`
      + (stats.sweptTo != null ? `, сверка до id ${stats.sweptTo}${stats.sweepDone ? ' (завершена)' : ''}, удалено ${stats.deleted}` : ''));
    return stats;
  } catch (e) {
    console.error('[my-tasks-sync] тик упал:', e instanceof Error ? e.message : e);
    return null;
  } finally {
    running = false;
  }
}

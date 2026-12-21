// Синхронизация задач Битрикса для «Моих задач» — страховка и сверка (решение владельца №1, 21.12; MY_TASKS_SPEC.md,
// «Синхронизация»). Основной поток — события вебхука в реальном времени (features/my-tasks/engine/events.ts). Здесь —
// то, что события не покрывают. Пишет только public.my_tasks_bx / my_tasks_deadline_log / my_tasks_sync_state
// (миграция 336). Битрикс — только чтение, основной вебхук (BITRIX_WEBHOOK_URL, владелец портала — видит все задачи).
//
// Тик раз в 3 минуты (instrumentation.ts → scheduleMyTasksSync, ключ myTasksSync в BACKGROUND_JOBS_ALLOW):
//   1) догон из sa.bitrix_task_payload_raw по отметке raw_mark — события, пропущенные за рестарт/падение очереди: задачи,
//      у которых событие новее нашей записи, уходят в ту же очередь событий (без REST здесь);
//   2) опрос изменённых tasks.task.list `>=CHANGED_DATE` — не чаще раза в POLL_EVERY_MS (страховка, обычно 1 запрос);
//   3) сверка (все id диапазонами, ловит удалённые и пропуски) — ТОЛЬКО по ручному ключу sweep_mode в my_tasks_sync_state:
//        off (или нет строки) — не идёт;
//        run     — от sweep_cursor (или sweep_from, или 1) до sweep_to (или последнего id), sweep_batches_per_tick batch
//                  за тик, курсор сохраняется после каждого batch (возобновление с места); по концу → off, а если пройден
//                  весь портал (от 1 до последнего id) — last_sweep_at и режим nightly;
//        nightly — раз в 20 ч ночью (20:00–07:00 МСК), весь портал, днём не идёт; курсор — тот же.
// Все вызовы REST — через общий лимитер (lib/bitrix/restLimiter.ts): не чаще раза в секунду на процесс, пауза с backoff
// при QUERY_LIMIT_EXCEEDED у кого угодно. Превышение посреди сверки — стоп до следующего тика, курсор не теряется.
// Перенос срока ловится сравнением со строкой в таблице (detectMoves) → журнал + счётчики на задаче.
// Лог — строки [my-tasks-sync].
import { analyticsDb, systemDb } from '@/lib/db/clients';
import { bx } from '@/lib/bitrix/notify';
import { isPoliteHours } from '@/lib/bitrix/dealAddress';
import { isQueryLimit, noteQueryLimit, restSlot } from '@/lib/bitrix/restLimiter';
import {
  changedParams, missingInRange, PAGE, parsePage, planSweep, rangeBatch, type SweepPlan, type SweepState, type SyncedTask,
} from '@/features/my-tasks/engine/syncCore';
import { getState, markDeleted, setState, undefinedTable, writeTasks } from '@/features/my-tasks/engine/store';
import { enqueueMyTaskEvent, queueSize, type MyTaskEvent } from '@/features/my-tasks/engine/events';

export { getState, writeTasks };

const OVERLAP_MS = 5 * 60_000;
const MAX_TICK_PAGES = 40;
const POLL_EVERY_MS = 12 * 60_000;
/** Диапазонов по 50 id в одном batch сверки: 25 → 1250 id за запрос (полегче для портала, чем 50). */
export const SWEEP_RANGES = 25;
export const SWEEP_SPAN = SWEEP_RANGES * PAGE;
const BATCH_PAUSE_MS = 2_000;
const RAW_PAGE = 5000;

let running = false;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function webhook(): string {
  const w = (process.env.BITRIX_WEBHOOK_URL ?? '').replace(/\/+$/, '');
  if (!w) throw new Error('Не задан BITRIX_WEBHOOK_URL');
  return w;
}

type BatchCall = (cmd: Record<string, string>) => Promise<{ result: Record<string, unknown>; errors: Record<string, unknown> }>;
type ListCall = (params: Record<string, unknown>) => Promise<unknown>;

const realBatch: BatchCall = async cmd => {
  await restSlot();
  const res = await bx(webhook(), 'batch', { halt: 0, cmd }) as { result?: { result?: Record<string, unknown>; result_error?: Record<string, unknown> } };
  const errs = res.result?.result_error;
  return { result: res.result?.result ?? {}, errors: errs && !Array.isArray(errs) ? errs : {} };
};
const realList: ListCall = async params => {
  await restSlot();
  return (await bx(webhook(), 'tasks.task.list', params) as { result?: unknown }).result;
};

/** Последний id задачи портала (для границы сверки). */
async function maxTaskId(list: ListCall): Promise<number> {
  const r = await list({ select: ['ID'], order: { ID: 'desc' }, start: 0 }) as { tasks?: { id?: unknown }[] } | null;
  return Number(r?.tasks?.[0]?.id) || 0;
}

// ── 1. Догон из payload_raw ──────────────────────────────────────────────────────────────────────────────────────────

/** Задачи из новых строк payload_raw, у которых событие новее нашей записи, — в очередь событий. Без REST. */
export async function catchUpFromRaw(): Promise<{ scanned: number; queued: number }> {
  const markS = await getState('raw_mark');
  if (!markS) {
    // Первый запуск — история не нужна (её принесёт сверка): отметка = последняя строка.
    const r = await analyticsDb().query<{ id: string | null }>(`SELECT max(id)::text AS id FROM sa.bitrix_task_payload_raw`);
    await setState('raw_mark', r.rows[0]?.id ?? '0');
    return { scanned: 0, queued: 0 };
  }
  const r = await analyticsDb().query<{ task_id: string; at: Date; ev: string; last_id: string }>(
    `SELECT task_id::text, max(received_at) AS at, max(upper(event)) AS ev, max(id)::text AS last_id
       FROM (SELECT id, task_id, received_at, event FROM sa.bitrix_task_payload_raw WHERE id > $1 ORDER BY id LIMIT ${RAW_PAGE}) p
      GROUP BY task_id`, [markS]);
  if (!r.rows.length) return { scanned: 0, queued: 0 };
  const ids = r.rows.map(x => Number(x.task_id));
  const ours = await systemDb().query<{ task_id: string; synced_at: Date }>(
    `SELECT task_id::text, synced_at FROM public.my_tasks_bx WHERE task_id = ANY($1::bigint[])`, [ids]);
  const synced = new Map(ours.rows.map(x => [Number(x.task_id), new Date(x.synced_at).getTime()]));
  let queued = 0;
  for (const x of r.rows) {
    const id = Number(x.task_id);
    if ((synced.get(id) ?? 0) >= new Date(x.at).getTime()) continue;
    enqueueMyTaskEvent(id, (x.ev === 'ONTASKADD' ? 'ONTASKADD' : 'ONTASKUPDATE') as MyTaskEvent);
    queued++;
  }
  const last = r.rows.reduce((m, x) => Math.max(m, Number(x.last_id)), Number(markS));
  await setState('raw_mark', String(last));
  return { scanned: r.rows.length, queued };
}

// ── 2. Опрос изменённых ──────────────────────────────────────────────────────────────────────────────────────────────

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

// ── 3. Сверка ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Один batch сверки с id from (≤ toIncl): upsert пришедших, пометка удалённых (только в диапазонах, ответивших без ошибки). */
export async function sweepBatch(from: number, toIncl: number, call: BatchCall = realBatch):
  Promise<{ n: number; deleted: number; moves: number; limited: boolean }> {
  const ranges = Math.max(1, Math.min(SWEEP_RANGES, Math.ceil((toIncl - from + 1) / PAGE)));
  const cmd = rangeBatch(from, ranges);
  const { result, errors } = await call(cmd);
  const limited = Object.values(errors).some(isQueryLimit);
  if (limited) noteQueryLimit();
  const all: SyncedTask[] = [];
  const okRanges: number[] = [];
  for (const key of Object.keys(cmd)) {
    if (key in errors || !(key in result)) continue;
    okRanges.push(Number(key.slice(1)));
    all.push(...parsePage(result[key]));
  }
  const moves = await writeTasks(all);
  const toExcl = from + ranges * PAGE;
  const known = await systemDb().query<{ task_id: string }>(
    `SELECT task_id::text FROM public.my_tasks_bx WHERE task_id >= $1 AND task_id < $2 AND NOT is_deleted`, [from, toExcl]);
  const got = new Set(all.map(t => t.taskId));
  const knownIds = known.rows.map(r => Number(r.task_id));
  const deleted = await markDeleted(okRanges.flatMap(r => missingInRange(knownIds, got, r, r + PAGE)));
  return { n: all.length, deleted, moves, limited };
}

async function runSweep(plan: SweepPlan, stats: MyTasksTickStats): Promise<void> {
  let from = plan.from;
  for (let b = 0; b < plan.batches && from <= plan.to; b++) {
    const r = await sweepBatch(from, plan.to);
    stats.deleted += r.deleted; stats.moves += r.moves; stats.swept += r.n;
    if (r.limited) { stats.limited = true; break; } // курсор не двигаем — диапазон повторится
    from += SWEEP_SPAN;
    await setState('sweep_cursor', String(from));
    if (from <= plan.to) await sleep(BATCH_PAUSE_MS);
  }
  stats.sweptTo = from;
  if (from > plan.to) {
    await setState('sweep_cursor', null);
    stats.sweepDone = true;
    if (plan.fullPass) {
      await setState('last_sweep_at', new Date().toISOString());
      await setState('sweep_mode', 'nightly');
    } else await setState('sweep_mode', 'off');
  }
}

// ── Тик ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface MyTasksTickStats {
  rawQueued: number; changed: number | null; moves: number; swept: number; sweptTo: number | null; sweepDone: boolean;
  deleted: number; limited: boolean
}

export async function myTasksSyncTick(now = Date.now()): Promise<MyTasksTickStats | null> {
  if (running) return null;
  running = true;
  const stats: MyTasksTickStats = { rawQueued: 0, changed: null, moves: 0, swept: 0, sweptTo: null, sweepDone: false, deleted: 0, limited: false };
  try {
    let watermark: string | null;
    try { watermark = await getState('watermark'); } catch (e) {
      if (undefinedTable(e)) { console.warn('[my-tasks-sync] миграция 336 не накатана — пропускаю'); return null; }
      throw e;
    }

    // 1) Догон пропущенных событий.
    try { stats.rawQueued = (await catchUpFromRaw()).queued; } catch (e) {
      console.warn('[my-tasks-sync] догон payload_raw не удался:', e instanceof Error ? e.message.slice(0, 200) : e);
    }

    // 2) Опрос изменённых — раз в 12 мин. Без знака (первый запуск) — знак = сейчас, прошлое принесёт сверка.
    if (!watermark) await setState('watermark', new Date(now).toISOString());
    else {
      const lastPoll = Date.parse((await getState('last_poll_at')) ?? '') || 0;
      if (now - lastPoll >= POLL_EVERY_MS) {
        const r = await syncChanged(Date.parse(watermark) - OVERLAP_MS);
        stats.changed = r.n; stats.moves += r.moves;
        if (r.maxChanged) await setState('watermark', new Date(Math.max(r.maxChanged, Date.parse(watermark))).toISOString());
        await setState('last_poll_at', new Date(now).toISOString());
      }
    }
    await setState('last_tick_ok', new Date().toISOString());

    // 3) Сверка — только по ключу sweep_mode.
    const [mode, cursor, from, to, perTick, lastSweepAt] = await Promise.all(
      ['sweep_mode', 'sweep_cursor', 'sweep_from', 'sweep_to', 'sweep_batches_per_tick', 'last_sweep_at'].map(getState));
    const state: SweepState = { mode, cursor, from, to, perTick, lastSweepAt };
    const polite = isPoliteHours(new Date(now));
    if (planSweep(state, now, Number.MAX_SAFE_INTEGER, polite)) {
      const plan = planSweep(state, now, await maxTaskId(realList), polite);
      if (plan) await runSweep(plan, stats);
    }

    console.log(`[my-tasks-sync] догон ${stats.rawQueued} (в очереди ${queueSize()})`
      + (stats.changed != null ? `, опрос: изменено ${stats.changed}` : '') + `, переносов ${stats.moves}`
      + (stats.sweptTo != null ? `, сверка до id ${stats.sweptTo}${stats.sweepDone ? ' (завершена)' : ''}, задач ${stats.swept}, удалено ${stats.deleted}` : '')
      + (stats.limited ? ', упёрлись в лимит REST — продолжу в следующем тике' : ''));
    return stats;
  } catch (e) {
    if (isQueryLimit(e)) {
      console.warn('[my-tasks-sync] QUERY_LIMIT_EXCEEDED — тик прерван, продолжу в следующем (курсоры сохранены)');
      return { ...stats, limited: true };
    }
    console.error('[my-tasks-sync] тик упал:', e instanceof Error ? e.message.slice(0, 300) : e);
    return null;
  } finally {
    running = false;
  }
}

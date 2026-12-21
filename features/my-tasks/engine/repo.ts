// Чтение задач для «Моих задач». Основной источник — своя синхронизация public.my_tasks_bx (миграция 336, все роли).
// До миграции или пока первая заливка не прошла — откат на копию Roan sa.bitrix_task_current: там только исполнитель и
// постановщик (соисполнителей/наблюдателей в копии нет) — раздел честно пишет это плашкой.
import { analyticsDb, systemDb } from '@/lib/db/clients';
import type { MyTask, SyncInfo } from './types';

const STALE_MS = 15 * 60_000;
/** Закрытые за столько дней попадают во «Все» без поиска; старше — только поиском. */
export const CLOSED_RECENT_DAYS = 14;
const ROW_LIMIT = 2000;

const undefinedSchema = (e: unknown) => ['42P01', '42703'].includes(String((e as { code?: string })?.code));

interface Row {
  task_id: string; title: string | null; status: number; group_id: number | null; group_name: string | null;
  responsible_id: number | null; responsible_name: string | null; created_by: number | null; creator_name: string | null;
  accomplices: number[] | null; auditors: number[] | null; deadline_at: Date | null; created_at: Date | null;
  changed_at: Date | null; closed_at: Date | null; priority: number | null; deal_id: string | null;
  deadline_moves: number | null; deadline_moves_by_executor: number | null;
}

const isoOf = (d: Date | null) => (d ? new Date(d).toISOString() : null);
const s = (v: number | null) => (v ? String(v) : null);

function toTask(r: Row): MyTask {
  return {
    id: Number(r.task_id), title: r.title?.trim() || `Задача № ${r.task_id}`, status: Number(r.status),
    groupId: r.group_id ?? null, groupName: r.group_name ?? null,
    responsibleId: s(r.responsible_id), responsibleName: r.responsible_name ?? null,
    creatorId: s(r.created_by), creatorName: r.creator_name ?? null,
    accomplices: (r.accomplices ?? []).map(String), auditors: (r.auditors ?? []).map(String),
    deadline: isoOf(r.deadline_at), createdAt: isoOf(r.created_at), changedAt: isoOf(r.changed_at), closedAt: isoOf(r.closed_at),
    priority: r.priority ?? 1, dealId: r.deal_id ? Number(r.deal_id) : null, dealAmount: null,
    deadlineMoves: r.deadline_moves ?? 0, deadlineMovesByExecutor: r.deadline_moves_by_executor ?? 0,
  };
}

/** Есть ли своя синхронизация и когда она последний раз прошла. */
export async function syncInfo(): Promise<SyncInfo & { ready: boolean }> {
  try {
    const r = await systemDb().query<{ key: string; value: string | null }>(
      `SELECT key, value FROM public.my_tasks_sync_state WHERE key IN ('last_tick_ok', 'last_sweep_at')`);
    const m = new Map(r.rows.map(x => [x.key, x.value]));
    const ready = !!m.get('last_sweep_at');
    const at = m.get('last_tick_ok') ?? null;
    return { source: ready ? 'own' : 'copy', syncedAt: ready ? at : null, stale: ready && (!at || Date.now() - Date.parse(at) > STALE_MS), ready };
  } catch (e) {
    if (!undefinedSchema(e)) console.warn('[my-tasks] состояние синка:', e instanceof Error ? e.message : e);
    return { source: 'copy', syncedAt: null, stale: false, ready: false };
  }
}

// changed_at своей таблицы — с учётом комментариев из событий вебхука (last_comment_at): комментарий — тоже «движение» (isStale).
const OWN_COLS = `task_id::text, title, status, group_id, group_name, responsible_id, responsible_name, created_by, creator_name,
  accomplices, auditors, deadline_at, created_at,
  greatest(changed_at, last_comment_at) AS changed_at,
  closed_at, priority, deal_id::text, deadline_moves, deadline_moves_by_executor`;
const COPY_COLS = `task_id::text, title, status, group_id, NULL::text AS group_name, responsible_id, responsible_name, created_by,
  NULL::text AS creator_name, NULL::int[] AS accomplices, NULL::int[] AS auditors, deadline_at, created_at, changed_at, closed_at,
  coalesce(priority::int, 1) AS priority, deal_id::text, 0 AS deadline_moves, 0 AS deadline_moves_by_executor`;

/**
 * Задачи людей во всех ролях: открытые + закрытые недавно (или все, если withClosed), опционально поиск по названию/№.
 * ids — Bitrix id людей (обычно один). Возвращает задачи и признак обрезки по лимиту.
 */
export async function loadTasksFor(ids: string[], opts: { withClosed?: boolean; q?: string; own: boolean }): Promise<{ tasks: MyTask[]; truncated: boolean }> {
  const people = ids.map(Number).filter(n => Number.isInteger(n) && n > 0);
  if (!people.length) return { tasks: [], truncated: false };
  const q = (opts.q ?? '').trim();
  const params: unknown[] = [people];
  let closedWhere = '';
  if (!opts.withClosed && !q) {
    params.push(CLOSED_RECENT_DAYS);
    closedWhere = `AND (status IN (1, 2, 3, 4, 6) OR closed_at >= now() - make_interval(days => $${params.length}::int))`;
  }
  let qWhere = '';
  if (q) {
    params.push(/^\d+$/.test(q) ? Number(q) : -1, `%${q.replace(/[%_\\]/g, m => `\\${m}`)}%`);
    qWhere = `AND (task_id = $${params.length - 1}::bigint OR title ILIKE $${params.length})`;
  }
  const own = opts.own;
  const sql = own
    ? `SELECT ${OWN_COLS} FROM public.my_tasks_bx
        WHERE NOT is_deleted AND (responsible_id = ANY($1::int[]) OR created_by = ANY($1::int[])
              OR accomplices && $1::int[] OR auditors && $1::int[])
          ${closedWhere} ${qWhere}
        ORDER BY (status IN (1, 2, 3, 4, 6)) DESC, coalesce(changed_at, created_at) DESC NULLS LAST LIMIT ${ROW_LIMIT + 1}`
    : `SELECT ${COPY_COLS} FROM sa.bitrix_task_current
        WHERE NOT is_deleted AND (responsible_id = ANY($1::int[]) OR created_by = ANY($1::int[]))
          ${closedWhere} ${qWhere}
        ORDER BY (status IN (1, 2, 3, 4, 6)) DESC, coalesce(changed_at, created_at) DESC NULLS LAST LIMIT ${ROW_LIMIT + 1}`;
  const pool = own ? systemDb() : analyticsDb();
  const r = await pool.query<Row>(sql, params);
  const rows = r.rows.slice(0, ROW_LIMIT);
  const tasks = rows.map(toTask);
  await fillNamesAndAmounts(tasks);
  return { tasks, truncated: r.rows.length > ROW_LIMIT };
}

/** Одна задача по id (для проверки доступа карточки). */
export async function loadTask(taskId: number, own: boolean): Promise<MyTask | null> {
  const r = own
    ? await systemDb().query<Row>(`SELECT ${OWN_COLS} FROM public.my_tasks_bx WHERE task_id = $1 AND NOT is_deleted`, [taskId])
    : await analyticsDb().query<Row>(`SELECT ${COPY_COLS} FROM sa.bitrix_task_current WHERE task_id = $1 AND NOT is_deleted`, [taskId]);
  if (!r.rows[0]) return null;
  const t = toTask(r.rows[0]);
  await fillNamesAndAmounts([t]);
  return t;
}

/** Журнал переносов срока задачи (новые сверху). */
export async function deadlineLog(taskId: number): Promise<{ oldDeadline: string | null; newDeadline: string | null; at: string; byExecutor: boolean }[]> {
  try {
    const r = await systemDb().query<{ old_deadline: Date | null; new_deadline: Date | null; at: Date; by_executor: boolean }>(
      `SELECT old_deadline, new_deadline, coalesce(changed_at, seen_at) AS at, by_executor
         FROM public.my_tasks_deadline_log WHERE task_id = $1 ORDER BY id DESC LIMIT 50`, [taskId]);
    return r.rows.map(x => ({ oldDeadline: isoOf(x.old_deadline), newDeadline: isoOf(x.new_deadline), at: new Date(x.at).toISOString(), byExecutor: x.by_executor }));
  } catch (e) {
    if (undefinedSchema(e)) return [];
    throw e;
  }
}

/** Переносы срока исполнителем за 30 дней — по людям («Отдел», решение №3). */
export async function movesByExecutor30d(ids: string[]): Promise<Map<string, number>> {
  const people = ids.map(Number).filter(n => Number.isInteger(n) && n > 0);
  if (!people.length) return new Map();
  try {
    const r = await systemDb().query<{ rid: string; n: number }>(
      `SELECT responsible_id::text AS rid, count(*)::int AS n FROM public.my_tasks_deadline_log
        WHERE by_executor AND responsible_id = ANY($1::int[]) AND seen_at >= now() - interval '30 days' GROUP BY 1`, [people]);
    return new Map(r.rows.map(x => [x.rid, x.n]));
  } catch (e) {
    if (undefinedSchema(e)) return new Map();
    throw e;
  }
}

/** Имена людей из оргструктуры (синк мог не принести имя) и суммы сделок для ранжирования. */
async function fillNamesAndAmounts(tasks: MyTask[]): Promise<void> {
  const need = new Set<number>();
  for (const t of tasks) {
    if (t.responsibleId && !t.responsibleName) need.add(Number(t.responsibleId));
    if (t.creatorId && !t.creatorName) need.add(Number(t.creatorId));
  }
  const deals = [...new Set(tasks.map(t => t.dealId).filter((x): x is number => !!x))];
  const [names, amounts] = await Promise.all([
    need.size ? analyticsDb().query<{ id: string; name: string | null }>(
      `SELECT DISTINCT ON (manager_bitrix_user_id) manager_bitrix_user_id::text AS id, manager_name AS name
         FROM sa.org_resolved_hierarchy WHERE manager_bitrix_user_id = ANY($1::int[])`, [[...need]],
    ).then(r => new Map(r.rows.map(x => [x.id, x.name?.trim() || null]))).catch(() => new Map<string, string | null>()) : Promise.resolve(new Map<string, string | null>()),
    deals.length ? analyticsDb().query<{ id: string; amount: string | null }>(
      `SELECT deal_id::text AS id, amount::text FROM sa.deals WHERE deal_id = ANY($1::bigint[])`, [deals],
    ).then(r => new Map(r.rows.map(x => [x.id, x.amount != null ? Number(x.amount) : null]))).catch(() => new Map<string, number | null>()) : Promise.resolve(new Map<string, number | null>()),
  ]);
  for (const t of tasks) {
    if (!t.responsibleName && t.responsibleId) t.responsibleName = names.get(t.responsibleId) ?? null;
    if (!t.creatorName && t.creatorId) t.creatorName = names.get(t.creatorId) ?? null;
    if (t.dealId) t.dealAmount = amounts.get(String(t.dealId)) ?? null;
  }
}

/** Имена по Bitrix id (для карточки: соисполнители, наблюдатели). */
export async function namesOf(ids: string[]): Promise<Map<string, string>> {
  const nums = ids.map(Number).filter(n => Number.isInteger(n) && n > 0);
  if (!nums.length) return new Map();
  const r = await analyticsDb().query<{ id: string; name: string | null }>(
    `SELECT DISTINCT ON (manager_bitrix_user_id) manager_bitrix_user_id::text AS id, manager_name AS name
       FROM sa.org_resolved_hierarchy WHERE manager_bitrix_user_id = ANY($1::int[])`, [nums]).catch(() => ({ rows: [] as { id: string; name: string | null }[] }));
  return new Map(r.rows.filter(x => x.name).map(x => [x.id, x.name!.trim()]));
}

/** Закрытое мной как исполнителем за 30 дней по дням МСК: сколько и сколько в срок (без срока — не в счёт «в срок %»). */
export async function closedDaily(id: string, own: boolean): Promise<{ day: string; n: number; withDeadline: number; onTime: number }[]> {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return [];
  const table = own ? 'public.my_tasks_bx' : 'sa.bitrix_task_current';
  try {
    const r = await (own ? systemDb() : analyticsDb()).query<{ day: string; n: number; with_deadline: number; on_time: number }>(
      `SELECT to_char((closed_at AT TIME ZONE 'Europe/Moscow')::date, 'YYYY-MM-DD') AS day, count(*)::int AS n,
              count(*) FILTER (WHERE deadline_at IS NOT NULL)::int AS with_deadline,
              count(*) FILTER (WHERE deadline_at IS NOT NULL AND closed_at <= deadline_at)::int AS on_time
         FROM ${table}
        WHERE NOT is_deleted AND status = 5 AND responsible_id = $1::int AND closed_at >= now() - interval '31 days'
        GROUP BY 1 ORDER BY 1`, [n]);
    return r.rows.map(x => ({ day: x.day, n: x.n, withDeadline: x.with_deadline, onTime: x.on_time }));
  } catch (e) {
    if (undefinedSchema(e)) return [];
    throw e;
  }
}

/** Закрыто исполнителем с начала недели (МСК, с понедельника) — по людям («Команда»). */
export async function closedSince(ids: string[], since: Date, own: boolean): Promise<Map<string, number>> {
  const people = ids.map(Number).filter(n => Number.isInteger(n) && n > 0);
  if (!people.length) return new Map();
  const table = own ? 'public.my_tasks_bx' : 'sa.bitrix_task_current';
  try {
    const r = await (own ? systemDb() : analyticsDb()).query<{ rid: string; n: number }>(
      `SELECT responsible_id::text AS rid, count(*)::int AS n FROM ${table}
        WHERE NOT is_deleted AND status = 5 AND responsible_id = ANY($1::int[]) AND closed_at >= $2 GROUP BY 1`, [people, since]);
    return new Map(r.rows.map(x => [x.rid, x.n]));
  } catch (e) {
    if (undefinedSchema(e)) return new Map();
    throw e;
  }
}

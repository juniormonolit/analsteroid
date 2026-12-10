// Живые статусы задач Задачника — tasks.task.list по GROUP_ID проекта (как канбан больших чеков,
// features/big-deals-kanban/engine/load.ts), не копия Roan: она отстаёт. Кэш 3 мин (SWR в Redis,
// без Redis — в памяти процесса). Изменения статуса заодно пишутся в tasker_tasks.bitrix_status —
// по ним автозамер знает, что задача закрыта, а доска не пустеет, если Битрикс недоступен.
// С 03.12 — и срок: перенос в Битриксе попадает в tasker_tasks.deadline и журнал переносов (deadlines.ts).
import { systemDb } from '@/lib/db/clients';
import { cachedSwr } from '@/lib/cache/redis';
import { bxBatch, taskWebhook, type BatchCmd } from '@/features/big-deals-kanban/engine/rest';
import { persistDeadlines } from './deadlines';
import { getEmployeeDirectory } from '@/lib/org/employeeDirectory';

export interface LiveTask {
  id: number;
  status: number;
  closedDate: string | null;
  deadline: string | null;
  startPlan: string | null;
  endPlan: string | null;
  /** Исполнитель в Битриксе (RESPONSIBLE_ID; 07.12). В старом кэше снимка поля нет — undefined. */
  responsibleId?: string | null;
  /** Когда в Битриксе последний раз менялся статус (STATUS_CHANGED_DATE; 10.12): у задачи «ждёт контроля» (4) — момент
   *  сдачи на проверку, откуда бы ни сдали. В старом кэше снимка поля нет — undefined. */
  statusChangedAt?: string | null;
}

const FRESH_SEC = 180;
const KEEP_SEC = 24 * 3600;
const CLOSED_DAYS = 120;
const SELECT = ['ID', 'STATUS', 'STATUS_CHANGED_DATE', 'CLOSED_DATE', 'DEADLINE', 'START_DATE_PLAN', 'END_DATE_PLAN', 'RESPONSIBLE_ID'];

interface RawTask { id: string; status: string; statusChangedDate?: string | null; closedDate?: string | null; deadline?: string | null; startDatePlan?: string | null; endDatePlan?: string | null; responsibleId?: string | number | null }

const iso = (s: string | null | undefined) => (s ? new Date(s).toISOString() : null);

interface LiveSnap { at: number; tasks: LiveTask[] }

async function fetchLive(groupId: number): Promise<LiveSnap> {
  const startedAt = Date.now();
  const closedSince = new Date(Date.now() - CLOSED_DAYS * 86400_000).toISOString();
  const filters: Record<string, Record<string, unknown>> = {
    open: { GROUP_ID: groupId, '<REAL_STATUS': 5 },
    closed: { GROUP_ID: groupId, '>=REAL_STATUS': 5, '>=CLOSED_DATE': closedSince },
  };
  const cmd = (f: Record<string, unknown>, start: number): BatchCmd => ({
    method: 'tasks.task.list', params: { filter: f, select: SELECT, order: { ID: 'asc' }, start },
  });
  const first: Record<string, BatchCmd> = {};
  for (const [k, f] of Object.entries(filters)) first[k] = cmd(f, 0);
  const r1 = await bxBatch<{ tasks: RawTask[] }>(taskWebhook(), first);
  const all: RawTask[] = Object.values(r1.result).flatMap(p => p?.tasks ?? []);
  const rest: Record<string, BatchCmd> = {};
  for (const [k, f] of Object.entries(filters)) {
    const total = Number(r1.total[k] ?? 0);
    for (let s = 50; s < total; s += 50) rest[`${k}_${s}`] = cmd(f, s);
  }
  if (Object.keys(rest).length) {
    const r2 = await bxBatch<{ tasks: RawTask[] }>(taskWebhook(), rest);
    all.push(...Object.values(r2.result).flatMap(p => p?.tasks ?? []));
  }
  const byId = new Map<number, LiveTask>();
  for (const t of all) {
    byId.set(Number(t.id), {
      id: Number(t.id), status: Number(t.status) || 0, statusChangedAt: iso(t.statusChangedDate), closedDate: iso(t.closedDate), deadline: iso(t.deadline),
      startPlan: iso(t.startDatePlan), endPlan: iso(t.endDatePlan),
      responsibleId: t.responsibleId != null && String(t.responsibleId) !== '0' ? String(t.responsibleId) : null,
    });
  }
  const list = [...byId.values()];
  // Срок, перенесённый прямо в Битриксе (собрание 03.12 п.3) — до статусов: те двигают updated_at.
  await persistDeadlines(list, startedAt).catch(e => console.warn('[tasker] persist deadlines', e instanceof Error ? e.message : e));
  await persistStatuses(list).catch(e => console.warn('[tasker] persist statuses', e instanceof Error ? e.message : e));
  await persistResponsible(list).catch(e => console.warn('[tasker] persist responsible', e instanceof Error ? e.message : e));
  return { at: Date.now(), tasks: list };
}

async function persistStatuses(list: LiveTask[]): Promise<void> {
  if (!list.length) return;
  // «На доработку» (318) — ДО статусов (нужен прежний bitrix_status): вернули прямо в Битриксе (4 → 1/2/3 у задачи с
  // контролем) — отмечаем; сдали заново (4) или закрыли (5/7) — снимаем. До миграции 318 — молча без этого.
  await systemDb().query(
    `UPDATE tasker_tasks t
        SET returned_at = CASE WHEN x.status IN (4, 5, 7) THEN NULL ELSE COALESCE(t.returned_at, now()) END,
            returned_by = CASE WHEN x.status IN (4, 5, 7) OR t.returned_at IS NOT NULL THEN t.returned_by ELSE 'в Битриксе' END,
            return_comment = CASE WHEN x.status IN (4, 5, 7) OR t.returned_at IS NOT NULL THEN t.return_comment ELSE NULL END
       FROM unnest($1::bigint[], $2::int[]) AS x(id, status)
      WHERE t.bitrix_task_id = x.id AND t.bitrix_status IS DISTINCT FROM x.status
        AND ((x.status IN (4, 5, 7) AND t.returned_at IS NOT NULL)
          OR (t.bitrix_status = 4 AND x.status IN (1, 2, 3) AND (t.kind = 'deal' OR t.task_control)))`,
    [list.map(t => t.id), list.map(t => t.status)],
  ).catch(e => { if ((e as { code?: string })?.code !== '42703') throw e; });
  await systemDb().query(
    `UPDATE tasker_tasks t SET bitrix_status = x.status,
            closed_at = CASE WHEN x.status = 5 THEN COALESCE(x.closed::timestamptz, t.closed_at, now()) ELSE NULL END,
            updated_at = now()
       FROM unnest($1::bigint[], $2::int[], $3::text[]) AS x(id, status, closed)
      WHERE t.bitrix_task_id = x.id AND t.bitrix_status IS DISTINCT FROM x.status`,
    [list.map(t => t.id), list.map(t => t.status), list.map(t => t.closedDate)],
  );
}

/**
 * Исполнитель из Битрикса (миграция 320; собрание 07.12 п.1). Всегда — в bitrix_responsible_id. «Ведёт» (executor_*)
 * у «Практики» синк подтягивает, только если исполнителя сменили НЕ на менеджера (РОП → другой РОП/директор, или
 * старая практика «на менеджере» переведена в Битриксе на РОПа — случай Черникова/Новикова). Сменили НА менеджера —
 * executor не трогаем: окно задачи показывает плашку «Исполнитель в Битриксе — менеджер» и кнопку «Вернуть РОПа».
 * До миграции 320 — молча ничего (42703).
 */
async function persistResponsible(list: LiveTask[]): Promise<void> {
  const xs = list.filter(t => t.responsibleId);
  if (!xs.length) return;
  const ids = xs.map(t => t.id);
  const resp = xs.map(t => t.responsibleId as string);
  const moved = await systemDb().query<{ id: string; resp: string }>(
    `WITH x AS (SELECT * FROM unnest($1::bigint[], $2::text[]) AS x(id, resp)),
          upd AS (
            UPDATE tasker_tasks t SET bitrix_responsible_id = x.resp
              FROM x WHERE t.bitrix_task_id = x.id AND t.bitrix_responsible_id IS DISTINCT FROM x.resp
            RETURNING t.id, x.resp, t.kind, t.executor_bitrix_id, t.manager_bitrix_id)
     SELECT id, resp FROM upd
      WHERE kind = 'practice' AND resp <> manager_bitrix_id AND resp IS DISTINCT FROM executor_bitrix_id`,
    [ids, resp],
  ).catch(e => { if ((e as { code?: string })?.code === '42703') return { rows: [] }; throw e; });
  if (!moved.rows.length) return;
  const dir = await getEmployeeDirectory().catch(() => null);
  for (const m of moved.rows) {
    const name = dir?.get(Number(m.resp))?.name ?? null;
    await systemDb().query(
      `UPDATE tasker_tasks SET executor_bitrix_id = $2, executor_name = COALESCE($3, '#' || $2), updated_at = now() WHERE id = $1`,
      [m.id, m.resp, name]);
  }
}

// Без Redis cachedSwr считает каждый раз — держим свой слой в памяти (как big-deals load.ts).
const mem = new Map<number, { at: number; data: LiveSnap }>();

/** Живые задачи проекта + момент снимка (строки БД свежее снимка — PATCH из Монолитики — побеждают). */
export async function loadLiveTasks(groupId: number | null, opts: { force?: boolean } = {}): Promise<{ at: number; byId: Map<number, LiveTask> } | null> {
  if (!groupId) return null;
  try {
    const m = mem.get(groupId);
    let data: LiveSnap;
    if (!opts.force && m && Date.now() - m.at < FRESH_SEC * 1000) data = m.data;
    else {
      data = opts.force ? await fetchLive(groupId) : await cachedSwr(`tasker:live:v2:${groupId}`, FRESH_SEC, KEEP_SEC, () => fetchLive(groupId));
      mem.set(groupId, { at: Date.now(), data });
    }
    return { at: data.at, byId: new Map(data.tasks.map(t => [t.id, t])) };
  } catch (e) {
    console.warn('[tasker] живые статусы недоступны:', e instanceof Error ? e.message : e);
    return null;
  }
}

export function invalidateLive(groupId: number | null): void {
  if (groupId) mem.delete(groupId);
}

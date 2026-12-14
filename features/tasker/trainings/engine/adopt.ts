// Привязка «осиротевших» задач «Теория» к занятию (жалоба владельца 14.12: «в пятницу перенёс с 9:30 на 16:15, он
// даже пишет, что был на занятии, а всё равно предлагает отменить или подтвердить запись»).
// Перенос человека между занятиями в разделе обучений — это отписка со старого + запись на новое (или отмена старого
// занятия и новое). Отписка/отмена отвязывали задачу (training_event_id → NULL / на отменённое), а ручная запись на
// новое занятие задачу не подхватывала: задача висела в очереди тренера «один на один» на старое время, а «Проведено»
// нового занятия её не закрывало (закрывает только привязанные). Здесь — одно правило «чья это задача»:
// открытая «Теория» того же менеджера по теме занятия (показатель занятия или цель записи), не привязанная к живому
// занятию (нет привязки или привязана к отменённому), поставленная не позже дня занятия.
import 'server-only';
import type { PoolClient } from 'pg';
import { systemDb } from '@/lib/db/clients';

type Q = Pick<PoolClient, 'query'>;
const missing = (e: unknown) => ['42703', '42P01'].includes((e as { code?: string })?.code ?? '');

/**
 * Привязать к занятию осиротевшие задачи «Теория» записанных менеджеров: training_event_id, время задачи = время
 * занятия, у записи — ссылка на задачу (если её не было). managerIds — только эти; onlyAttended — только «был».
 * Возвращает id привязанных задач. До миграции 279 (нет kind/done_at) — ничего не делает.
 */
export async function adoptOrphanTheoryTasks(
  eventId: number, opts: { managerIds?: string[] | null; onlyAttended?: boolean } = {}, db: Q = systemDb(),
): Promise<number[]> {
  const r = await db.query<{ id: string; manager: string }>(
    `WITH cand AS (
       SELECT DISTINCT ON (t.id) t.id, x.manager_bitrix_user_id AS manager, e.start_at, e.duration_min
         FROM tasker_training_enrollments x
         JOIN tasker_training_events e ON e.id = x.event_id AND e.cancelled_at IS NULL
         JOIN tasker_tasks t ON t.manager_bitrix_id = x.manager_bitrix_user_id
          AND t.kind = 'theory' AND t.cancelled_at IS NULL AND t.closed_at IS NULL AND t.done_at IS NULL AND t.verdict IS NULL
          AND COALESCE(t.bitrix_status, 0) NOT IN (5, 6, 7)
          AND (t.metric_id = ANY(e.metric_ids) OR t.metric_id = ANY(x.goal_metric_ids))
          AND t.created_at <= e.start_at + interval '1 day'
          AND (t.training_event_id IS NULL
               OR EXISTS (SELECT 1 FROM tasker_training_events o WHERE o.id = t.training_event_id AND o.cancelled_at IS NOT NULL))
        WHERE x.event_id = $1
          AND ($2::text[] IS NULL OR x.manager_bitrix_user_id = ANY($2::text[]))
          AND (NOT $3::boolean OR x.attended IS TRUE)
        ORDER BY t.id
     )
     UPDATE tasker_tasks t
        SET training_event_id = $1, slot_start = c.start_at, slot_end = c.start_at + make_interval(mins => c.duration_min), updated_at = now()
       FROM cand c WHERE t.id = c.id
     RETURNING t.id, c.manager`,
    [eventId, opts.managerIds?.length ? opts.managerIds : null, !!opts.onlyAttended],
  ).catch(e => { if (missing(e)) return { rows: [] as { id: string; manager: string }[] }; throw e; });
  for (const x of r.rows) {
    await db.query(
      `UPDATE tasker_training_enrollments SET tasker_task_id = $3
        WHERE event_id = $1 AND manager_bitrix_user_id = $2 AND tasker_task_id IS NULL`, [eventId, x.manager, x.id]);
  }
  return r.rows.map(x => Number(x.id));
}

/**
 * Задачи уходят с занятия (отписка менеджера / отмена занятия): отвязать и убрать время, если оно было временем
 * этого занятия — иначе задача висела в очереди «один на один» на прошедшее время. Своё время РОПа, отличное от
 * занятия, остаётся. managerId null — все задачи занятия (отмена).
 */
export async function releaseTasksFromEvent(eventId: number, managerId: string | null, db: Q = systemDb()): Promise<number> {
  const r = await db.query(
    `UPDATE tasker_tasks t
        SET training_event_id = NULL,
            slot_start = CASE WHEN t.slot_start = e.start_at THEN NULL ELSE t.slot_start END,
            slot_end   = CASE WHEN t.slot_start = e.start_at THEN NULL ELSE t.slot_end END,
            updated_at = now()
       FROM tasker_training_events e
      WHERE e.id = $1 AND t.training_event_id = e.id AND ($2::text IS NULL OR t.manager_bitrix_id = $2)
        AND t.closed_at IS NULL AND t.cancelled_at IS NULL`,
    [eventId, managerId]);
  return r.rowCount ?? 0;
}

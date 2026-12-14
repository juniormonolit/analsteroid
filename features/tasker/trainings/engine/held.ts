// Групповое обучение (правка владельца 07.12): «на Будковского поставили 10 задач, 2 РОПа, на одно обучение — связать,
// чтобы в общей карточке обучения он отметил присутствовавших, нажал „Проведено“ — и все задачи закрывались успешно,
// а неотмеченные как-то выделялись».
//  - markHeld — «Проведено»: неотмеченные становятся «не был» (явно, в журнале с auto), задачи «был» закрываются тем же
//    путём, что «Завершить» (patch.completeFromTraining), задачи «не был» — не закрываются: отвязка от занятия → снова
//    в очереди тренера, пометка «не был на обучении» (patch.markMissedTraining). Повторное нажатие — досинхронизация
//    (например, тренер поправил отметку после «Проведено»; setAttendance сам вызывает applyHeldFor для одного человека).
//  - mergeEvents — «Объединить»: два занятия, поставленные разными РОПами на одно время/тему, сливаются в одно —
//    записи и задачи переезжают в целевое, исходное отменяется (merged_into). Автосклейка уже есть при постановке
//    (autoTheory.placeTheoryEvent: тот же тренер + то же начало + та же тема → в группу).
import 'server-only';
import { systemDb } from '@/lib/db/clients';
import type { TrainingEvent } from '../types';
import { getEvent, TrainingError, type TrainingActor } from './index';
import { writeLog } from './results';
import { adoptOrphanTheoryTasks } from './adopt';
import { syncTrainingCalendar } from './calendar';
import { completeFromTraining, markMissedTraining } from '../../engine/patch';
import { invalidateLive } from '../../engine/live';
import { loadSettings } from '../../engine/config';

const undefinedColumn = (e: unknown) => (e as { code?: string })?.code === '42703';

interface HeldEvent { id: string; title: string; start_at: Date; cancelled_at: Date | null; held_at: Date | null; started: boolean }

async function loadHeldEvent(id: number): Promise<HeldEvent> {
  const r = await systemDb().query<HeldEvent>(
    `SELECT id, title, start_at, cancelled_at, held_at, start_at <= now() AS started FROM tasker_training_events WHERE id = $1`, [id],
  ).catch(e => { if (undefinedColumn(e)) throw new TrainingError('«Проведено» заработает после миграции 317', 409); throw e; });
  const e = r.rows[0];
  if (!e) throw new TrainingError('Обучение не найдено', 404);
  return e;
}

const label = (e: { title: string; start_at: Date }) =>
  `«${e.title}» ${e.start_at.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`;

export interface HeldResult { closed: number; missed: number; skipped: number; failed: { taskId: number; error: string }[] }

/** Задачи занятия по отметкам посещения: был → закрыть, не был → пометить и вернуть в очередь. managerIds — только они. */
export async function applyHeldFor(actor: TrainingActor, eventId: number, managerIds?: string[]): Promise<HeldResult> {
  const e = await loadHeldEvent(eventId);
  const out: HeldResult = { closed: 0, missed: 0, skipped: 0, failed: [] };
  if (!e.held_at) return out;
  // «Был» на занятии, а задача «Теория» осталась непривязанной (человека перенесли сюда с другого занятия, жалоба
  // 14.12) — сначала привязываем, иначе «Проведено» её не закрывает и она висит в очереди тренера.
  await adoptOrphanTheoryTasks(eventId, { managerIds: managerIds ?? null, onlyAttended: true })
    .catch(err => console.warn('[tasker/trainings] привязка задач при «Проведено»:', err instanceof Error ? err.message : err));
  const r = await systemDb().query<{ manager: string; attended: boolean | null; task_id: string }>(
    `SELECT x.manager_bitrix_user_id AS manager, x.attended, t.id AS task_id
       FROM tasker_training_enrollments x
       JOIN tasker_tasks t ON t.cancelled_at IS NULL AND t.manager_bitrix_id = x.manager_bitrix_user_id
                          AND (t.id = x.tasker_task_id OR t.training_event_id = x.event_id)
      WHERE x.event_id = $1 AND ($2::text[] IS NULL OR x.manager_bitrix_user_id = ANY($2::text[]))`,
    [eventId, managerIds?.length ? managerIds : null]);
  const who = actor.session.displayName || actor.session.login;
  const me = actor.session.bitrixUserId ? String(actor.session.bitrixUserId) : null;
  const seen = new Set<string>();
  for (const x of r.rows) {
    if (seen.has(x.task_id)) continue;
    seen.add(x.task_id);
    try {
      if (x.attended === true) {
        const res = await completeFromTraining(Number(x.task_id), { note: `Был на обучении ${label(e)} — отметил тренер (${who}).`, who, asBitrixId: me });
        if (res === 'closed') out.closed++; else out.skipped++;
      } else if (x.attended === false) {
        const res = await markMissedTraining(Number(x.task_id), { eventId, eventLabel: label(e), who, asBitrixId: me });
        if (res === 'marked') out.missed++; else out.skipped++;
      } else out.skipped++;
    } catch (err) {
      out.failed.push({ taskId: Number(x.task_id), error: err instanceof Error ? err.message : String(err) });
    }
  }
  if (out.closed || out.missed) invalidateLive((await loadSettings()).groupId);
  return out;
}

/** «Проведено»: тренер (или админ). Только после начала, не для отменённых. Неотмеченные → «не был». */
export async function markHeld(actor: TrainingActor, eventId: number): Promise<{ event: TrainingEvent } & HeldResult> {
  if (!actor.canManage) throw new TrainingError('Отмечает «Проведено» тренер', 403);
  const e = await loadHeldEvent(eventId);
  if (e.cancelled_at) throw new TrainingError('Обучение отменено', 409);
  if (!e.started) throw new TrainingError('«Проведено» — после начала обучения', 409);
  const db = systemDb();
  const n = await db.query<{ n: string }>('SELECT count(*) AS n FROM tasker_training_enrollments WHERE event_id = $1', [eventId]);
  if (!Number(n.rows[0].n)) throw new TrainingError('Никто не записан — закрывать нечего', 409);
  // Неотмеченные — явно «не был» (иначе выпали бы из оценки молча).
  const unmarked = await db.query<{ m: string }>(
    `UPDATE tasker_training_enrollments SET attended = false, attendance_marked_by = $2, attendance_marked_at = now()
      WHERE event_id = $1 AND attended IS NULL RETURNING manager_bitrix_user_id AS m`, [eventId, actor.session.id]);
  for (const u of unmarked.rows) {
    await writeLog(db, { eventId, managerId: u.m, action: 'absent', actorUserId: actor.session.id, details: { auto: 'held' } });
  }
  await db.query(`UPDATE tasker_training_events SET held_at = COALESCE(held_at, now()), held_by = COALESCE(held_by, $2), updated_at = now() WHERE id = $1`,
    [eventId, actor.session.displayName || actor.session.login]);
  const res = await applyHeldFor(actor, eventId);
  return { event: await getEvent(actor, eventId), ...res };
}

/** «Объединить»: source → target (тот же тренер, оба не отменены, source ещё не проведено). Тренер или админ. */
export async function mergeEvents(actor: TrainingActor, targetId: number, sourceId: number): Promise<{ event: TrainingEvent; moved: number }> {
  if (!actor.canManage) throw new TrainingError('Объединяет занятия тренер', 403);
  if (targetId === sourceId) throw new TrainingError('Это то же самое занятие');
  const db = systemDb();
  const client = await db.connect();
  let moved = 0;
  const people: string[] = [];
  try {
    await client.query('BEGIN');
    const ev = await client.query<{ id: string; trainer_bitrix_user_id: string | null; cancelled_at: Date | null; held_at: Date | null; metric_ids: string[]; capacity: number | null; start_at: Date; duration_min: number }>(
      `SELECT id, trainer_bitrix_user_id, cancelled_at, held_at, metric_ids, capacity, start_at, duration_min
         FROM tasker_training_events WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE`, [[targetId, sourceId]],
    ).catch(e => { if (undefinedColumn(e)) throw new TrainingError('«Объединить» заработает после миграции 317', 409); throw e; });
    const t = ev.rows.find(x => Number(x.id) === targetId);
    const s = ev.rows.find(x => Number(x.id) === sourceId);
    if (!t || !s) throw new TrainingError('Занятие не найдено', 404);
    if (t.cancelled_at || s.cancelled_at) throw new TrainingError('Одно из занятий отменено', 409);
    if (s.held_at) throw new TrainingError('Это занятие уже проведено — объединять нельзя', 409);
    if (String(t.trainer_bitrix_user_id ?? '') !== String(s.trainer_bitrix_user_id ?? '')) throw new TrainingError('Объединять можно занятия одного тренера', 409);
    const src = await client.query<{ m: string }>('SELECT manager_bitrix_user_id AS m FROM tasker_training_enrollments WHERE event_id = $1', [sourceId]);
    const have = new Set((await client.query<{ m: string }>('SELECT manager_bitrix_user_id AS m FROM tasker_training_enrollments WHERE event_id = $1', [targetId])).rows.map(x => x.m));
    const fresh = src.rows.filter(x => !have.has(x.m)).length;
    if (t.capacity != null && have.size + fresh > t.capacity) {
      throw new TrainingError(`В занятии ${t.capacity} мест, после объединения было бы ${have.size + fresh} — увеличьте лимит`, 409);
    }
    // Менеджеры, уже записанные в целевое: их запись остаётся, задача из исходного привязывается к ней (если своей нет).
    await client.query(
      `UPDATE tasker_training_enrollments tg SET tasker_task_id = COALESCE(tg.tasker_task_id, sx.tasker_task_id)
         FROM tasker_training_enrollments sx
        WHERE tg.event_id = $1 AND sx.event_id = $2 AND sx.manager_bitrix_user_id = tg.manager_bitrix_user_id`, [targetId, sourceId]);
    await client.query(
      `DELETE FROM tasker_training_enrollments sx USING tasker_training_enrollments tg
        WHERE sx.event_id = $2 AND tg.event_id = $1 AND tg.manager_bitrix_user_id = sx.manager_bitrix_user_id`, [targetId, sourceId]);
    const mv = await client.query<{ m: string }>(
      'UPDATE tasker_training_enrollments SET event_id = $1 WHERE event_id = $2 RETURNING manager_bitrix_user_id AS m', [targetId, sourceId]);
    people.push(...mv.rows.map(x => x.m));
    await client.query('DELETE FROM tasker_training_results WHERE event_id = ANY($1::bigint[])', [[targetId, sourceId]]);
    // Задачи исходного — на целевое; время задачи — время целевого занятия (только у задач со своим временем).
    const tasks = await client.query(
      `UPDATE tasker_tasks SET training_event_id = $1,
              slot_start = CASE WHEN slot_start IS NULL THEN NULL ELSE $3::timestamptz END,
              slot_end = CASE WHEN slot_start IS NULL THEN NULL ELSE $3::timestamptz + make_interval(mins => $4) END,
              deadline = GREATEST(deadline, $3::timestamptz + make_interval(mins => $4)), updated_at = now()
        WHERE training_event_id = $2 AND cancelled_at IS NULL`, [targetId, sourceId, t.start_at, t.duration_min]);
    moved = tasks.rowCount ?? 0;
    const metrics = [...new Set([...(t.metric_ids ?? []), ...(s.metric_ids ?? [])])];
    await client.query(`UPDATE tasker_training_events SET metric_ids = $2, calendar_sync_state = 'pending', updated_at = now() WHERE id = $1`, [targetId, metrics]);
    await client.query(
      `UPDATE tasker_training_events SET cancelled_at = now(), cancelled_by = $2, merged_into = $3, calendar_sync_state = 'pending', updated_at = now() WHERE id = $1`,
      [sourceId, actor.session.id, targetId]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  for (const m of people) {
    await writeLog(db, { eventId: targetId, managerId: m, action: 'enroll', actorUserId: actor.session.id, details: { mergedFrom: sourceId } });
  }
  await syncTrainingCalendar(sourceId); // исходное отменено → снять из календаря тренера
  await syncTrainingCalendar(targetId); // новые участники
  return { event: await getEvent(actor, targetId), moved };
}

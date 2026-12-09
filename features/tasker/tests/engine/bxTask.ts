// Назначение теста → задача Битрикса (миграция 309; просьба Будковского 01.12: «чтобы он ставился как задача,
// и РОП соисполнителем»). По образцу задач по сделке (engine/dealTasks.ts): исполнитель — менеджер, соисполнитель —
// его РОП (sa.org_resolved_hierarchy), постановщик — тренер занятия (или тренер из настроек Задачника), проект —
// группа Задачника. Срок задачи = срок назначения. В описании — ссылка «Пройти тест» в ЛК.
// Ретрай: тик тестов (testsTick) добивает назначения без задачи; задачу прошлой неудачной попытки ищем по маркеру
// в описании, чтобы таймаут ответа Битрикса не задвоил её. Менеджер отправил тест → задача закрывается
// (комментарий с баллом). Отмена назначения → комментарий и закрытие. Всё best effort: ошибка Битрикса не мешает
// ни назначению, ни прохождению (пишется в task_error).
import 'server-only';
import { systemDb } from '@/lib/db/clients';
import { bx } from '@/lib/bitrix/notify';
import { read, ropOfManager, taskWebhook, writeOnce } from '@/features/repeat-kanban/engine/createDeal';
import { callAsUserDetailed, UserCallUnsure } from '@/lib/bitrix/userTokens';
import { appBaseUrl, bxDate, loadSettings } from '../../engine/config';
import { isUntilPassed } from './attempts';
import { bitrixAppLink } from '@/lib/bitrix/appLink';

const MAX_ATTEMPTS = 6;
const markerOf = (assignmentId: string | number) => `TST-A${assignmentId}`;
const missingColumn = (e: unknown) => ['42703', '42P01'].includes((e as { code?: string })?.code ?? '');

interface Row {
  id: string; manager_bitrix_user_id: string; due_at: Date; assigned_at: Date; source: string;
  test_title: string; n: number; time_limit_min: number | null; max_attempts: number; training_title: string | null; trainer: string | null;
  bitrix_task_id: string | null; task_attempts: number;
}

async function loadRow(assignmentId: string): Promise<Row | null> {
  const r = await systemDb().query<Row>(
    `SELECT a.id, a.manager_bitrix_user_id, a.due_at, a.assigned_at, a.source, a.bitrix_task_id, a.task_attempts,
            COALESCE(v.title, t.title) AS test_title, jsonb_array_length(COALESCE(v.questions, t.questions)) AS n,
            COALESCE(v.time_limit_min, t.time_limit_min) AS time_limit_min,
            -- 319 попытки теста; 322 — выбранные РОПом при назначении; 0 = «до сдачи»
            COALESCE((to_jsonb(a) ->> 'max_attempts')::int, (to_jsonb(t) ->> 'max_attempts')::int, 1) AS max_attempts,
            e.title AS training_title, e.trainer_bitrix_user_id AS trainer
       FROM tasker_test_assignments a
       JOIN tasker_tests t ON t.id = a.test_id
       LEFT JOIN tasker_test_versions v ON v.id = t.current_version_id
       LEFT JOIN tasker_training_events e ON e.id = a.training_event_id
      WHERE a.id = $1 AND a.cancelled_at IS NULL`, [assignmentId]);
  return r.rows[0] ?? null;
}

/** Задача прошлой попытки (ответ Битрикса потерялся) — по маркеру в описании среди задач менеджера с момента назначения. */
async function findCreated(row: Row): Promise<number | null> {
  const since = new Date(row.assigned_at.getTime() - 5 * 60_000).toISOString();
  const res = await bx(taskWebhook(), 'tasks.task.list', {
    filter: { RESPONSIBLE_ID: Number(row.manager_bitrix_user_id), '>=CREATED_DATE': since },
    select: ['ID', 'DESCRIPTION'], order: { ID: 'desc' },
  }) as { result?: { tasks?: { id: string; description?: string }[] } };
  const hit = (res?.result?.tasks ?? []).find(t => (t.description ?? '').includes(markerOf(row.id)));
  return hit ? Number(hit.id) : null;
}

/** Поставить задачу «Пройти тест» по назначению. Возвращает id задачи или null (ошибка записана в task_error). */
export async function createAssignmentTask(assignmentId: string): Promise<number | null> {
  const db = systemDb();
  let row: Row | null;
  try {
    row = await loadRow(assignmentId);
  } catch (e) {
    if (missingColumn(e)) return null; // миграция 309 не накачена — назначение живёт как раньше (только бот)
    throw e;
  }
  if (!row || row.bitrix_task_id) return row?.bitrix_task_id ? Number(row.bitrix_task_id) : null;
  try {
    let id = row.task_attempts > 0 ? await findCreated(row).catch(() => null) : null;
    if (!id) {
      const settings = await loadSettings();
      const managerId = row.manager_bitrix_user_id;
      const rop = await ropOfManager(managerId).catch(() => null);
      const creator = row.trainer ?? settings.trainerId;
      const accomplices = rop && rop !== managerId ? [rop] : [];
      // Через приложение Битрикса (08.12): прямой адрес без сессии уводил на /login, а пароля у менеджеров нет.
      const link = await bitrixAppLink(`/profile/tests/${row.id}`, appBaseUrl());
      const title = `Пройти тест «${row.test_title}»${row.training_title ? ` по обучению «${row.training_title}»` : ''}`.slice(0, 250);
      const description = [
        row.training_title
          ? `Тест по материалам обучения «${row.training_title}». Пройдите его в Монолитике до срока задачи.`
          : 'Вам назначен тест. Пройдите его в Монолитике до срока задачи.',
        `Вопросов: ${row.n}${row.time_limit_min ? ` · на всё ${row.time_limit_min} мин.` : ''} · ${isUntilPassed(row.max_attempts) ? 'пересдача до сдачи — не сдали, проходите ещё раз' : (row.max_attempts ?? 1) > 1 ? `попыток: ${row.max_attempts}, засчитывается лучшая` : 'попытка одна'}.`,
        `[URL=${link}]Пройти тест[/URL]`,
        '',
        accomplices.length ? 'РОП — соисполнитель: видит результат и помогает разобрать ошибки.' : '',
        isUntilPassed(row.max_attempts) ? 'Задача закроется сама, когда тест будет сдан.'
          : (row.max_attempts ?? 1) > 1 ? 'Задача закроется сама, когда тест будет сдан или кончатся попытки.' : 'Задача закроется сама, когда тест будет отправлен.',
        `[COLOR=#999999]${markerOf(row.id)}[/COLOR]`,
      ].filter((x, i, a) => x !== '' || a[i - 1] !== '').join('\n');
      const fields: Record<string, unknown> = {
        TITLE: title,
        DESCRIPTION: description,
        RESPONSIBLE_ID: Number(managerId),
        ...(creator && creator !== managerId ? { CREATED_BY: Number(creator) } : {}),
        ...(accomplices.length ? { ACCOMPLICES: accomplices.map(Number) } : {}),
        ...(settings.groupId ? { GROUP_ID: settings.groupId } : {}),
        DEADLINE: bxDate(row.due_at.toISOString()),
        TASK_CONTROL: 'N',
      };
      const res = await writeOnce<{ task?: { id?: string | number } }>(taskWebhook(), 'tasks.task.add', { fields });
      id = Number(res?.task?.id ?? 0) || null;
      if (!id) throw new Error('Битрикс не вернул id задачи');
    }
    await db.query(
      `UPDATE tasker_test_assignments SET bitrix_task_id = $2, task_error = NULL, task_attempts = task_attempts + 1 WHERE id = $1`,
      [row.id, id]);
    return id;
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    console.warn(`[tasker/tests] задача Битрикса по назначению ${row.id}: ${msg}`);
    await db.query(`UPDATE tasker_test_assignments SET task_error = $2, task_attempts = task_attempts + 1 WHERE id = $1`, [row.id, msg]).catch(() => {});
    return null;
  }
}

/** Тик: назначения последних 30 дней без задачи (Битрикс не ответил при назначении). */
export async function retryAssignmentTasks(limit = 20): Promise<number> {
  const r = await systemDb().query<{ id: string }>(
    `SELECT a.id FROM tasker_test_assignments a
      WHERE a.bitrix_task_id IS NULL AND a.cancelled_at IS NULL AND a.task_attempts < $1
        AND a.assigned_at > now() - interval '30 days' AND a.due_at > now()
        AND NOT EXISTS (SELECT 1 FROM tasker_test_attempts x WHERE x.assignment_id = a.id AND x.submitted_at IS NOT NULL)
      ORDER BY a.id LIMIT $2`, [MAX_ATTEMPTS, limit]).catch(e => { if (missingColumn(e)) return { rows: [] }; throw e; });
  let made = 0;
  for (const x of r.rows) if (await createAssignmentTask(x.id)) made++;
  return made;
}

async function taskOf(assignmentId: string): Promise<number | null> {
  const r = await systemDb().query<{ bitrix_task_id: string | null }>(
    `SELECT bitrix_task_id FROM tasker_test_assignments WHERE id = $1`, [assignmentId]).catch(e => { if (missingColumn(e)) return { rows: [] }; throw e; });
  return r.rows[0]?.bitrix_task_id ? Number(r.rows[0].bitrix_task_id) : null;
}

/** Комментарий в задачу + закрыть её (тест отправлен / назначение отменено). */
export async function closeAssignmentTask(assignmentId: string, comment: string): Promise<void> {
  try {
    const id = await taskOf(assignmentId);
    if (!id) return;
    await writeOnce(taskWebhook(), 'task.commentitem.add', { TASKID: id, FIELDS: { POST_MESSAGE: comment } }).catch(() => {});
    await writeOnce(taskWebhook(), 'tasks.task.complete', { taskId: id });
    await systemDb().query(`UPDATE tasker_test_assignments SET task_closed_at = now() WHERE id = $1`, [assignmentId]);
  } catch (e) {
    console.warn(`[tasker/tests] закрыть задачу по назначению ${assignmentId}:`, e instanceof Error ? e.message : e);
  }
}

/** Комментарий в задачу «Пройти тест» без закрытия (не сдан, попытки ещё есть — 319). */
export async function commentAssignmentTask(assignmentId: string, comment: string): Promise<void> {
  try {
    const id = await taskOf(assignmentId);
    if (!id) return;
    await writeOnce(taskWebhook(), 'task.commentitem.add', { TASKID: id, FIELDS: { POST_MESSAGE: comment } });
  } catch (e) {
    console.warn(`[tasker/tests] комментарий в задачу по назначению ${assignmentId}:`, e instanceof Error ? e.message : e);
  }
}

/** Пересдача: вернуть задачу в работу с новым сроком (или поставить, если её не было). */
export async function reopenAssignmentTask(assignmentId: string, due: Date): Promise<void> {
  try {
    const id = await taskOf(assignmentId);
    if (!id) { await createAssignmentTask(assignmentId); return; }
    await writeOnce(taskWebhook(), 'tasks.task.renew', { taskId: id }).catch(() => {});
    await writeOnce(taskWebhook(), 'tasks.task.update', { taskId: id, fields: { DEADLINE: bxDate(due.toISOString()) } });
    await writeOnce(taskWebhook(), 'task.commentitem.add', { TASKID: id, FIELDS: { POST_MESSAGE: `Разрешена пересдача — пройдите тест ещё раз до ${due.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} МСК.` } }).catch(() => {});
    await systemDb().query(`UPDATE tasker_test_assignments SET task_closed_at = NULL WHERE id = $1`, [assignmentId]);
  } catch (e) {
    console.warn(`[tasker/tests] пересдача, задача по назначению ${assignmentId}:`, e instanceof Error ? e.message : e);
  }
}


/** Живой статус задачи «Пройти тест» (чтение вебхуком). */
export async function readAssignmentTask(taskId: number): Promise<{ status: number; closedAt: string | null }> {
  const r = await read<{ task?: { status?: string; closedDate?: string | null } }>('tasks.task.get', { taskId, select: ['ID', 'STATUS', 'CLOSED_DATE'] });
  const status = Number(r?.task?.status ?? 0);
  if (!status) throw new Error('Битрикс не отдал задачу (удалена или нет доступа)');
  return { status, closedAt: r?.task?.closedDate || null };
}

export type AcceptOutcome = { ok: true; status: number } | { ok: false; code: number; message: string };

/**
 * Принять задачу «Пройти тест» из окна результатов — СТРОГО от имени нажавшего (его OAuth-токен), без отката на вебхук:
 * приёмку видно в Битриксе под его именем. Из «ждёт контроля» (4) — approve; открытую — complete (без контроля
 * постановщика она сразу 5; с контролем станет 4 — тогда approve). Нет входа — честная ошибка, ничего не пишем.
 */
export async function acceptAssignmentTask(assignmentId: string, taskId: number, asBitrixId: string, comment: string): Promise<AcceptOutcome> {
  const fail = (code: number, message: string): AcceptOutcome => ({ ok: false, code, message });
  const call = async (method: string): Promise<AcceptOutcome | null> => {
    let r;
    try { r = await callAsUserDetailed<unknown>(asBitrixId, method, { taskId }); } catch (e) {
      if (e instanceof UserCallUnsure) return fail(504, 'Битрикс не ответил вовремя — откройте задачу и проверьте статус, прежде чем повторять');
      throw e;
    }
    if (r.ok) return null;
    if (r.reason === 'no_token' || r.reason === 'no_portal') {
      return fail(409, 'Нет вашего входа в Битрикс: откройте Монолитику из Битрикса (левое меню портала) и повторите — задача принимается от вашего имени. Ничего не изменено.');
    }
    if (r.error === 'insufficient_scope') return fail(403, 'У приложения Монолитики в Битриксе нет прав на задачи — сообщите администратору');
    if (/ACCESS|DENIED|PERMISSION|ERROR_CORE|ACTION_NOT_ALLOWED/i.test(`${r.error} ${r.description}`)) {
      return fail(403, method === 'tasks.task.approve'
        ? 'Битрикс не дал вам принять задачу: из «ждёт контроля» её принимает постановщик (тренер). Откройте задачу в Битриксе.'
        : 'Битрикс не дал вам закрыть задачу — откройте её в Битриксе.');
    }
    return fail(502, `Битрикс не принял задачу: ${r.description || r.error}`);
  };
  const before = await readAssignmentTask(taskId);
  if (before.status === 5 || before.status === 7) return fail(409, 'Задача уже закрыта');
  if (before.status !== 4) {
    const e = await call('tasks.task.complete');
    if (e) return e;
  }
  let st = (await readAssignmentTask(taskId)).status;
  if (st === 4) {
    const e = await call('tasks.task.approve');
    if (e) return e;
    st = (await readAssignmentTask(taskId)).status;
  }
  // Комментарий — тоже от него; не вышел — не страшно, задача уже закрыта.
  await callAsUserDetailed(asBitrixId, 'task.commentitem.add', { TASKID: taskId, FIELDS: { POST_MESSAGE: comment } }).catch(() => null);
  if (st === 5) await systemDb().query(`UPDATE tasker_test_assignments SET task_closed_at = now() WHERE id = $1`, [assignmentId]).catch(() => {});
  return { ok: true, status: st };
}

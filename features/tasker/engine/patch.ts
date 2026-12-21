// PATCH задачи: смена статуса (перетаскивание по доске / кнопки карточки = смена в Битриксе); перенос слота/срока.
// Правка 23.11 (TASKER_FEEDBACK_2026-11-23.md п.2–3): «Ждёт контроля» нет — исполнитель завершает сам, но
// обязательно с «Что сделано» (комментарий в задачу Битрикса + done_note); ошибочное завершение можно откатить,
// пока нет вердикта замера. Менеджер — объект задачи — статус не меняет.
// С 03.12 (ТЗ 2026-12-03_tasker.md п.1) у задач по сделке и «Практики» (постановщик ≠ исполнитель) — снова контроль:
// сдача исполнителя → «Ждёт контроля» → «Принять» / «Вернуть» (review). Переносы срока — в журнал (deadlines.ts).
import { systemDb } from '@/lib/db/clients';
import type { SessionUser } from '@/lib/auth/session';
import { canSeeManager, type SessionScope } from '@/lib/org/sessionScope';
import type { TaskerPatchableStatus, TaskerPatchRequest, TaskerTask } from '../types';
import { bxDate, loadSettings, TaskerError, toMskIso } from './config';
import { drainTask, enqueue, type BxOp } from './bitrix';
import { canChangeStatusOf, canRestoreRopOf, canReviewOf, executorOnlyOf, getTask, getTaskRow, isControlled, submitsForReview, viewerOf, type TaskRow } from './repo';
import { userAccessToken } from '@/lib/bitrix/userTokens';
import { logDeadlineChange } from './deadlines';
import { invalidateLive } from './live';
import { hardConflictMessage } from './availability';
import { copiedTrainerFeedback, REPORT_COPY_MESSAGE } from '../reportCopy';
import { isAddressTaskMarker, validateObjectAddress } from '@/features/big-deals-kanban/gasbeton/rules';

const PATCHABLE: TaskerPatchableStatus[] = ['new', 'in_progress', 'done'];
// Порог отчёта (tasker_settings 'done_note', «Шаблоны») с 01.12 — МЯГКИЙ: короче порога интерфейс переспрашивает
// «точно отправить?», но сервер принимает (решение владельца 01.12: «сжалиться над РОПами»). Пустой отчёт — нельзя.
const EMPTY_NOTE = 'Напишите, что сделали с менеджером: какие сделки разобрали, что нашли, что поручили';

/** «Большой чек по газобетону» (v2, 15.12): задачу «Укажите адрес объекта» закрывают только с адресом — он и есть отчёт
 *  («Адрес объекта: …» + комментарий, если написали). «Париж» (самовывоз) и пустое — отказ. */
function addressNote(b: TaskerPatchRequest): { note: string; address: string } {
  const v = validateObjectAddress(b.objectAddress);
  if (!v.ok) throw new TaskerError(v.error, 'bad_request', 422);
  const extra = typeof b.doneNote === 'string' ? b.doneNote.trim().slice(0, 3000) : '';
  return { note: `Адрес объекта: ${v.address}${extra ? `\n${extra}` : ''}`, address: v.address };
}

/** Видит задачу (и может к ней обращаться): срез, постановщик, исполнитель, РОП, директор, наблюдатель, сам менеджер. */
export function canTouchTask(session: SessionUser, scope: SessionScope, row: TaskRow): boolean {
  const me = session.bitrixUserId ? String(session.bitrixUserId) : null;
  return canSeeManager(scope, row.manager_bitrix_id) || row.creator_user_id === session.id
    || (!!me && (row.rop_bitrix_id === me || row.director_bitrix_id === me || row.manager_bitrix_id === me
      || row.executor_bitrix_id === me || row.creator_bitrix_id === me || (row.auditor_ids ?? []).includes(me)));
}

const isClosed = (row: TaskRow) => row.done_at !== null || [4, 5, 7].includes(Number(row.bitrix_status ?? 0));

/**
 * Отчёт «Что сделано» — не копия комментария тренера (собрание 14.12). Сравниваем с комментариями тренера по занятию
 * этой задачи и по занятиям менеджера за 60 дней. До миграции 304 (нет колонки) — без проверки.
 */
async function assertOwnWords(row: TaskRow, note: string): Promise<void> {
  const r = await systemDb().query<{ f: string }>(
    `SELECT x.trainer_feedback AS f FROM tasker_training_enrollments x JOIN tasker_training_events e ON e.id = x.event_id
      WHERE x.trainer_feedback IS NOT NULL
        AND (x.tasker_task_id = $1 OR (x.manager_bitrix_user_id = $2 AND e.start_at > now() - interval '60 days'))`,
    [row.id, String(row.manager_bitrix_id)],
  ).catch(e => { if (['42703', '42P01'].includes((e as { code?: string })?.code ?? '')) return { rows: [] as { f: string }[] }; throw e; });
  if (copiedTrainerFeedback(note, r.rows.map(x => x.f))) throw new TaskerError(REPORT_COPY_MESSAGE, 'bad_request', 422);
}

export async function patchTask(session: SessionUser, scope: SessionScope, id: number, body: unknown): Promise<{ task: TaskerTask; warning: string | null }> {
  const b = (body ?? {}) as TaskerPatchRequest;
  const row = await getTaskRow(id);
  if (!row || !canTouchTask(session, scope, row)) throw new TaskerError('Задача не найдена', 'forbidden', 404);
  const viewer = viewerOf(session);
  const me = viewer.bitrixId;
  const mayChange = canChangeStatusOf(row, viewer);
  // Задача с контролем: работа исполнителя — только у него (Попов 21.12); остальным — понятный отказ, а не общий.
  const executorWork = executorOnlyOf(row) && !mayChange
    ? `Сдаёт задачу и пишет отчёт исполнитель${row.executor_name ? ` (${row.executor_name})` : ''}; постановщик принимает работу или возвращает на доработку`
    : null;

  const ops: BxOp[] = [];
  const sets: string[] = [];
  const params: unknown[] = [id];
  const who = session.displayName || 'пользователь Монолитики';

  // Оптимистичный статус Битрикса после записи (синк перепишет фактическим).
  let optimistic: number | null = null;
  // «На доработку» (318): 'set' — РОП вернул, 'clear' — сдали заново / закрыли. Отдельным UPDATE: до миграции не мешает.
  let returned: { mode: 'set'; comment: string } | { mode: 'clear' } | null = null;

  // Перенос срока из Монолитики — в журнал (собрание 03.12 п.3); пишем после UPDATE задачи.
  let deadlineLog: { to: string; source: 'monolitika' | 'review' } | null = null;
  // «Вернуть РОПа» (320): исполнитель в Битриксе после записи.
  let restoredRop: string | null = null;
  const isDeal = row.kind === 'deal';
  const addressTask = isAddressTaskMarker(row.marker);
  // Адрес объекта, принятый этим запросом (задача «Укажите адрес объекта») — после UPDATE уходит в отметку БЧ (шаг 2).
  let objectAddress: string | null = null;

  if (b.review !== undefined) {
    // Приёмка задачи с контролем (жалоба Осипова/Попова 02.12; «Практика» — собрание 03.12): «Принять» — закрыть из
    // «ждёт контроля»; «Вернуть» — в работу исполнителю с обязательным комментарием (и, по желанию, новым сроком).
    const action = b.review?.action;
    if (action !== 'accept' && action !== 'return') throw new TaskerError('Неизвестное действие приёмки');
    if (!isControlled(row)) throw new TaskerError('У этой задачи нет контроля постановщика — исполнитель закрывает её сам');
    if (!canReviewOf(row, viewer)) throw new TaskerError((row.kind ?? 'practice') === 'practice'
      ? 'Практику принимает и возвращает директор или постановщик; сам исполнитель — нет'
      : 'Принимает и возвращает постановщик, РОП или директор; сам исполнитель — нет', 'forbidden', 403);
    if (!row.bitrix_task_id) throw new TaskerError('Задача ещё не создана в Битриксе', 'bitrix', 409);
    const bs = Number(row.bitrix_status ?? 2);
    const comment = typeof b.review.comment === 'string' ? b.review.comment.trim().slice(0, 4000) : '';
    if (action === 'accept') {
      if (bs !== 4) throw new TaskerError(bs === 5 || bs === 7 ? 'Задача уже закрыта' : `${isDeal ? 'Менеджер' : 'Исполнитель'} ещё не завершил задачу — принимать нечего`, 'bad_request', 409);
      // У «Практики» отчёт «Что сделано» и его автор — от исполнителя при сдаче; приёмка их не перетирает.
      if (isDeal || !row.done_at) {
        sets.push('done_at = now()');
        params.push(who); sets.push(`done_by = $${params.length}`);
      }
      ops.push({ op: 'comment', text: `[B]Работа принята[/B] (${who}, Задачник Монолитики).${comment ? `\n${comment}` : ''}`, authorBitrixId: me });
      ops.push({ op: 'review', action: 'accept', asBitrixId: me });
      optimistic = 5;
      returned = { mode: 'clear' };
    } else {
      if (bs !== 4 && !isClosed(row)) throw new TaskerError(`Задача и так в работе у ${isDeal ? 'менеджера' : 'исполнителя'}`, 'bad_request', 409);
      if (!isDeal && row.verdict) throw new TaskerError('По задаче уже есть итог замера — вернуть нельзя. Нужен новый подход — поставьте новую задачу', 'bad_request', 409);
      // Комментарий необязателен (тезис владельца 07.12: «при возвращении задачи на доработку комментарий не обязателен»).
      let deadline: string | null = null;
      if (b.review.deadline) {
        deadline = toMskIso(b.review.deadline);
        // Срок в прошлом допустим — задача сразу просрочена (владелец 14.12: «Да пусть ставят на любое время. Хоть в прошлое»; до 14.12 — отказ).
        params.push(deadline); sets.push(`deadline = $${params.length}`);
        deadlineLog = { to: deadline, source: 'review' };
        // Новый срок — новая автопроверка: прошлый итог снимаем, к новому сроку Задачник проверит сделку заново.
        if (isDeal) sets.push('verdict = NULL', 'measured_snapshot = NULL', 'measured_at = NULL', 'measure_attempts = 0', 'measure_error = NULL');
      }
      sets.push('done_note = NULL', 'done_at = NULL', 'done_by = NULL');
      ops.push({ op: 'review', action: 'return', asBitrixId: me, deadline: deadline ? bxDate(deadline) : null });
      const dl = deadline ? ` · новый срок ${new Date(deadline).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}` : '';
      ops.push({ op: 'comment', text: `[B]На доработку[/B] (${who}, Задачник Монолитики)${dl}${comment ? `:\n${comment}` : '.'}`, authorBitrixId: me });
      optimistic = 2;
      returned = { mode: 'set', comment };
    }
  } else if (b.restoreRop) {
    // «Практика» на менеджере → снова на РОПе (собрание 07.12 п.1: «исполнитель должен быть Новиков, он ответственный
    // за результаты»). Контроль — у постановщика, если он не сам РОП (иначе принимать некому — Битрикс закроет сразу).
    if (!canRestoreRopOf(row, viewer)) throw new TaskerError('Вернуть практику РОПу может постановщик, РОП или директор', 'forbidden', 403);
    if (!row.bitrix_task_id) throw new TaskerError('Задача ещё не создана в Битриксе', 'bitrix', 409);
    const rop = row.rop_bitrix_id!;
    const ropName = row.rop_name ?? `#${rop}`;
    params.push(rop); sets.push(`executor_bitrix_id = $${params.length}`);
    params.push(ropName); sets.push(`executor_name = $${params.length}`);
    const control = !!row.creator_bitrix_id && row.creator_bitrix_id !== rop;
    if (control) sets.push('task_control = true');
    ops.push({ op: 'update', fields: { RESPONSIBLE_ID: Number(rop), ...(control ? { TASK_CONTROL: 'Y' } : {}) }, asBitrixId: null });
    ops.push({ op: 'comment', text: `[B]Исполнитель — РОП ${ropName}[/B] (${who}, Задачник Монолитики): практика — разбор РОПа с менеджером, `
      + `отвечает и сдаёт РОП${control ? ', принимает постановщик' : ''}.`, authorBitrixId: me });
    restoredRop = rop;
  } else if (b.status !== undefined) {
    if (!PATCHABLE.includes(b.status)) throw new TaskerError('Недопустимый статус');
    if (executorWork) throw new TaskerError(executorWork, 'forbidden', 403);
    if (!mayChange) throw new TaskerError('Менять статус может исполнитель (РОП или тренер) или постановщик; менеджеру задача видна только для чтения', 'forbidden', 403);
    // У открытой задачи по сделке вердикт — итог автопроверки к сроку, не закрытие: её можно завершить (баг 01.12).
    if (row.verdict && !(row.kind === 'deal' && !isClosed(row))) throw new TaskerError('По задаче уже есть итог замера — вернуть нельзя. Нужен новый подход — поставьте новую задачу', 'bad_request', 409);
    if (!row.bitrix_task_id) throw new TaskerError('Задача ещё не создана в Битриксе — статус поменять нельзя', 'bitrix', 409);
    // «Ждёт контроля»: дальше — только приёмка («Принять» / «Вернуть»), исполнитель сам свою сдачу не двигает.
    if (isControlled(row) && Number(row.bitrix_status ?? 0) === 4) {
      throw new TaskerError('Задача ждёт контроля — её принимает или возвращает постановщик (кнопки «Принять» / «Вернуть»)', 'bad_request', 409);
    }
    if (b.status === 'done') {
      let note = typeof b.doneNote === 'string' ? b.doneNote.trim().slice(0, 4000) : '';
      if (addressTask) ({ note, address: objectAddress } = addressNote(b));
      if (!note) throw new TaskerError(EMPTY_NOTE);
      if (!addressTask) await assertOwnWords(row, note);
      params.push(note); sets.push(`done_note = $${params.length}`);
      sets.push('done_at = now()');
      params.push(who); sets.push(`done_by = $${params.length}`);
      ops.push({ op: 'comment', text: `[B]Что сделано[/B] (${who}):\n${note}`, authorBitrixId: me });
    } else if (isClosed(row)) {
      // Откат ошибочного завершения: снова в работе, резюме снимаем (при новом завершении напишут заново).
      sets.push('done_note = NULL', 'done_at = NULL', 'done_by = NULL');
      ops.push({ op: 'comment', text: `[COLOR=#999999]Завершение отменено (${who}) — задача снова в работе.[/COLOR]` });
    }
    // Задача с контролем постановщика: исполнитель (менеджер у сделки, РОП у «Практики») завершает → «ждёт контроля» (4),
    // принять от его имени (или вебхуком) нельзя — это делает постановщик/РОП/директор «Принять» (02.12, 03.12).
    // Исполнитель, он же постановщик, — Битрикс закрывает сразу, контроля нет.
    // Правка РОПов 07.12: «задача закрывается только РОПом, менеджер отмечает результат и ждёт подтверждения» — исполнитель-
    // менеджер сдаёт на проверку всегда; старая задача без контроля (бэкфилл 279) переводится на контроль прямо сейчас.
    const managerCompletes = b.status === 'done' && submitsForReview(row, me);
    if (managerCompletes) {
      // Сдача — только от имени исполнителя: вебхук (админ) закрыл бы задачу сразу, мимо контроля.
      if (!(await userAccessToken(me).catch(() => null))) {
        // Подсказываем «Завершить» в Битриксе — значит, задача там должна быть на контроле уже сейчас.
        if (!isControlled(row) && row.bitrix_task_id) {
          await systemDb().query('UPDATE tasker_tasks SET task_control = true, updated_at = now() WHERE id = $1', [id]);
          await enqueue(id, [{ op: 'update', fields: { TASK_CONTROL: 'Y' }, asBitrixId: null }]);
          await drainTask(id, { force: true }).catch(() => null);
        }
        throw new TaskerError('Сдать на проверку из Монолитики можно, когда она подключена к вашему Битриксу: откройте Монолитику из Битрикса '
          + 'и повторите. Или нажмите «Завершить» в самой задаче Битрикса — она уйдёт на проверку РОПу.', 'bitrix', 409);
      }
      if (!isControlled(row)) {
        ops.push({ op: 'update', fields: { TASK_CONTROL: 'Y' }, asBitrixId: null });
        sets.push('task_control = true');
      }
    }
    if (b.status === 'done') returned = { mode: 'clear' };
    ops.push({ op: 'status', target: b.status, asBitrixId: me, ...(managerCompletes ? { noApprove: true } : {}) });
    optimistic = managerCompletes ? 4 : { new: 2, in_progress: 3, done: 5 }[b.status];
  } else if (typeof b.doneNote === 'string') {
    // Закрыли прямо в Битриксе без отчёта (собрание 30.11 п.2) — отчёт дописывается в Задачнике, задача остаётся закрытой.
    if (executorWork) throw new TaskerError(executorWork, 'forbidden', 403);
    if (!mayChange) throw new TaskerError('Отчёт пишет исполнитель (РОП или тренер) или постановщик', 'forbidden', 403);
    if (!isClosed(row)) throw new TaskerError('Отчёт пишется при завершении задачи — кнопкой «Завершить»');
    if (row.done_note) throw new TaskerError('Отчёт по задаче уже есть', 'bad_request', 409);
    let note = b.doneNote.trim().slice(0, 4000);
    if (addressTask) ({ note, address: objectAddress } = addressNote(b));
    if (!note) throw new TaskerError(EMPTY_NOTE);
    if (!addressTask) await assertOwnWords(row, note);
    params.push(note); sets.push(`done_note = $${params.length}`);
    sets.push('done_at = now()');
    params.push(who); sets.push(`done_by = $${params.length}`);
    if (row.bitrix_task_id) ops.push({ op: 'comment', text: `[B]Что сделано[/B] (${who}, отчёт дописан после закрытия):\n${note}`, authorBitrixId: me });
  }

  const fields: Record<string, unknown> = {};
  if (b.slot !== undefined || b.deadline !== undefined) {
    if (!viewer.canManage && row.executor_bitrix_id !== me) throw new TaskerError('Переносить сроки может исполнитель или постановщик', 'forbidden', 403);
    // Задача по сделке: исполнитель — сам менеджер, свой срок он не переносит (собрание 03.12 п.3, ALLOW_CHANGE_DEADLINE='N').
    if (isDeal && !!me && me === row.manager_bitrix_id) throw new TaskerError('Срок задачи по сделке переносит постановщик или РОП, не менеджер', 'forbidden', 403);
    if (b.slot !== undefined) {
      if (b.slot === null) {
        sets.push('slot_start = NULL', 'slot_end = NULL');
        fields.START_DATE_PLAN = ''; fields.END_DATE_PLAN = '';
      } else {
        const start = toMskIso(b.slot.start, '10:00:00');
        const end = new Date(new Date(start).getTime() + row.duration_min * 60_000).toISOString();
        // Собрание 26.11, п.3: у исполнителя и менеджера не бывает двух работ Задачника в одно время.
        const exec = row.executor_bitrix_id && row.executor_bitrix_id !== row.manager_bitrix_id ? row.executor_bitrix_id : row.rop_bitrix_id;
        const msg = await hardConflictMessage(
          [...(exec && !row.training_event_id ? [{ id: exec, role: 'Исполнитель' }] : []), { id: row.manager_bitrix_id, role: 'Менеджер' }],
          [{ start: Date.parse(start), end: Date.parse(end) }], { taskId: id, sessionId: row.session_id ? Number(row.session_id) : null });
        if (msg) throw new TaskerError(`Время занято — перенос не сохранён. ${msg}`, 'bad_request', 409);
        params.push(start); sets.push(`slot_start = $${params.length}`);
        params.push(end); sets.push(`slot_end = $${params.length}`);
        fields.START_DATE_PLAN = bxDate(start); fields.END_DATE_PLAN = bxDate(end);
      }
    }
    if (b.deadline !== undefined) {
      const dl = toMskIso(b.deadline);
      params.push(dl); sets.push(`deadline = $${params.length}`);
      deadlineLog = { to: dl, source: 'monolitika' };
      fields.DEADLINE = bxDate(dl);
    }
    if (row.bitrix_task_id || row.sync_state === 'pending') ops.push({ op: 'update', fields, asBitrixId: me });
    // Слот задачи без сессии = событие в календаре исполнителя (менеджер — участник).
    if (b.slot !== undefined && !row.session_id) ops.push({ op: 'task_calendar' });
  }
  if (!ops.length && !sets.length) throw new TaskerError('Нечего менять');

  if (sets.length) await systemDb().query(`UPDATE tasker_tasks SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, params);
  if (objectAddress) {
    const { recordObjectAddress } = await import('@/features/big-deals-kanban/gasbeton/address');
    await recordObjectAddress(row.marker, objectAddress, who)
      .catch(e => console.warn('[tasker] адрес объекта (БЧ газобетон):', e instanceof Error ? e.message : e));
  }
  if (returned) {
    await systemDb().query(returned.mode === 'set'
      ? `UPDATE tasker_tasks SET returned_at = now(), returned_by = $2, return_comment = $3 WHERE id = $1`
      : `UPDATE tasker_tasks SET returned_at = NULL WHERE id = $1 AND returned_at IS NOT NULL`,
    returned.mode === 'set' ? [id, who, returned.comment] : [id])
      .catch(e => { if ((e as { code?: string })?.code !== '42703') throw e; }); // до миграции 318 — без «На доработку»
  }
  if (restoredRop) {
    await systemDb().query('UPDATE tasker_tasks SET bitrix_responsible_id = $2 WHERE id = $1', [id, restoredRop])
      .catch(e => { if ((e as { code?: string })?.code !== '42703') throw e; }); // до миграции 320
  }
  if (deadlineLog) {
    await logDeadlineChange({ taskId: id, oldDeadline: row.deadline, newDeadline: deadlineLog.to, byBitrixId: me, byName: who, source: deadlineLog.source })
      .catch(e => console.warn('[tasker] журнал переносов:', e instanceof Error ? e.message : e));
  }
  if (optimistic !== null) {
    // Оптимистично: доска сразу показывает новую колонку; синк перепишет фактическим статусом.
    await systemDb().query(
      `UPDATE tasker_tasks SET bitrix_status = $2, closed_at = CASE WHEN $2 = 5 THEN now() ELSE NULL END, updated_at = now() WHERE id = $1`, [id, optimistic]);
  }
  await enqueue(id, ops);
  const res = await drainTask(id, { force: true }).catch(e => ({ done: 0, error: e instanceof Error ? e.message : String(e) }));
  invalidateLive((await loadSettings()).groupId);
  const task = await getTask(id, viewer);
  if (!task) throw new TaskerError('Задача не найдена', 'forbidden', 404);
  return { task, warning: res.error ? `Битрикс пока не принял изменение (${res.error}) — повторим автоматически` : null };
}

/**
 * Закрыть задачу по итогу группового обучения (тренер «Проведено», правка владельца 07.12) — тот же путь, что
 * «Завершить» в карточке: отчёт «Что сделано» в задачу (комментарий от тренера) + статус «Завершена» его токеном
 * (без токена — вебхуком, как у одиночной). У задачи с контролем постановщика отметка тренера «был» и есть приёмка —
 * закрываем до конца (complete + approve). Уже закрытые, отменённые, с вердиктом — не трогаем.
 */
export async function completeFromTraining(taskId: number, input: { note: string; who: string; asBitrixId: string | null }): Promise<'closed' | 'skipped'> {
  const row = await getTaskRow(taskId);
  if (!row || isClosed(row) || row.verdict) return 'skipped';
  if (!row.bitrix_task_id && row.sync_state !== 'pending') return 'skipped';
  await systemDb().query(
    `UPDATE tasker_tasks SET done_note = COALESCE(done_note, $2), done_at = now(), done_by = $3,
            training_missed_at = NULL, training_missed_event_id = NULL, updated_at = now() WHERE id = $1`,
    [taskId, input.note, input.who],
  ).catch(async e => {
    if ((e as { code?: string })?.code !== '42703') throw e; // до миграции 317
    await systemDb().query(`UPDATE tasker_tasks SET done_note = COALESCE(done_note, $2), done_at = now(), done_by = $3, updated_at = now() WHERE id = $1`,
      [taskId, input.note, input.who]);
  });
  await systemDb().query(
    `UPDATE tasker_tasks SET bitrix_status = 5, closed_at = now(), updated_at = now() WHERE id = $1`, [taskId]);
  await enqueue(taskId, [
    { op: 'comment', text: `[B]Что сделано[/B] (${input.who}):\n${input.note}`, authorBitrixId: input.asBitrixId },
    { op: 'status', target: 'done', asBitrixId: input.asBitrixId },
  ]);
  await drainTask(taskId, { force: true }).catch(e => console.warn('[tasker] закрытие по обучению:', e instanceof Error ? e.message : e));
  return 'closed';
}

/** Менеджер не был на групповом обучении: задача НЕ закрывается — отвязывается от прошедшего занятия (снова в очереди
 *  тренера на следующее), помечается «не был на обучении», в задачу — комментарий. */
export async function markMissedTraining(taskId: number, input: { eventId: number; eventLabel: string; who: string; asBitrixId: string | null }): Promise<'marked' | 'skipped'> {
  const row = await getTaskRow(taskId);
  if (!row || isClosed(row) || row.verdict) return 'skipped';
  const upd = await systemDb().query(
    `UPDATE tasker_tasks SET training_missed_at = now(), training_missed_event_id = $2,
            training_event_id = CASE WHEN training_event_id = $2 THEN NULL ELSE training_event_id END,
            slot_start = CASE WHEN training_event_id = $2 THEN NULL ELSE slot_start END,
            slot_end = CASE WHEN training_event_id = $2 THEN NULL ELSE slot_end END,
            updated_at = now()
      WHERE id = $1 AND training_missed_event_id IS DISTINCT FROM $2`, [taskId, input.eventId],
  ).catch(e => { if ((e as { code?: string })?.code === '42703') return { rowCount: 0 }; throw e; });
  if (!upd.rowCount) return 'skipped';
  if (row.bitrix_task_id || row.sync_state === 'pending') {
    await enqueue(taskId, [{ op: 'comment', authorBitrixId: input.asBitrixId,
      text: `[B]Не был на обучении[/B] ${input.eventLabel} (отметил ${input.who}). Задача не закрыта: менеджер снова в очереди тренера на следующее занятие. Не нужно — снимите задачу.` }]);
    await drainTask(taskId, { force: true }).catch(e => console.warn('[tasker] отметка «не был»:', e instanceof Error ? e.message : e));
  }
  return 'marked';
}

// Чтение задач и сессий Задачника из system БД + сведение со живыми статусами Битрикса.
import { loadGroupSets } from './executorGroups';
import { boardDoneWindowSql } from '../doneWindow';
import { taskGroup } from '../executorGroup';
import { measureWindow } from '../measureWindow';
import { systemDb } from '@/lib/db/clients';
import type { SessionUser } from '@/lib/auth/session';
import type { SessionScope } from '@/lib/org/sessionScope';
import { hasPerm } from '@/lib/auth/perms';
import type {
  Snapshot, TaskerChecklistItem, TaskerDealSnapshot, TaskerSession, TaskerStatus, TaskerSyncState, TaskerTask, TaskerTaskKind, TaskerTasksQuery, TaskerVerdict,
} from '../types';
import { bitrixTaskUrl, directorFor, loadMetricDefs, loadSettings, mskToday, type TaskerMetricDef, type TaskerSettings } from './config';
import { loadLiveTasks } from './live';
import { readCurrent } from './warm';
import { getEmployeeDirectory } from '@/lib/org/employeeDirectory';
import { workDaysBetween } from './deadlineMath';
import { hasFullManagerAccess } from '@/lib/org/managerAccess';

/** «Провёл»/«Перенести» у сессии: исполнитель сессии (РОП/тренер), его директор по продажам, админ. */
export function canManageSession(
  session: SessionUser, settings: TaskerSettings,
  dir: Map<number, { branch?: string | null }>, executorId: string,
): boolean {
  if (hasFullManagerAccess(session)) return true;
  const me = session.bitrixUserId ? String(session.bitrixUserId) : null;
  if (!me) return false;
  if (me === executorId) return true;
  const branch = dir.get(Number(executorId))?.branch ?? null;
  return directorFor(settings, branch) === me;
}

export interface TaskRow {
  id: string; bitrix_task_id: string | null; marker: string;
  manager_bitrix_id: string; manager_name: string | null; rop_bitrix_id: string | null; rop_name: string | null;
  director_bitrix_id: string | null; director_name: string | null; creator_bitrix_id: string | null;
  creator_user_id: string | null; creator_name: string | null; dept_name: string | null;
  metric_id: string; period_from: string; period_to: string; snapshot: Snapshot; target: string | null;
  template_id: number | null; title: string; body: string; deadline: Date; duration_min: number;
  slot_start: Date | null; slot_end: Date | null; control_date: string; bitrix_status: number | null; closed_at: Date | null; cancelled_at?: Date | null;
  verdict: TaskerVerdict | null; measured_value: string | null; measured_at: Date | null;
  session_id: string | null; training_event_id: string | null; checklist: TaskerChecklistItem[];
  training_missed_at?: Date | null; // 317
  sync_state: TaskerSyncState; sync_error: string | null; created_at: Date; updated_at: Date;
  // 279
  kind: TaskerTaskKind | null; executor_bitrix_id: string | null; executor_name: string | null; auditor_ids: string[] | null;
  done_note: string | null; done_at: Date | null; done_by: string | null;
  calendar_event_id: string | null; calendar_owner_id: string | null;
  // 289 — задачи по сделке
  deal_id?: string | null; deal_snapshot?: TaskerDealSnapshot | null; measured_snapshot?: unknown;
  // 316 — контроль постановщика, исходный срок (до миграции колонок нет — undefined)
  task_control?: boolean | null; deadline_initial?: Date | null;
  // 318 — «На доработку»
  returned_at?: Date | null; returned_by?: string | null; return_comment?: string | null;
  // 320 — исполнитель в Битриксе (синк)
  bitrix_responsible_id?: string | null;
}

export { canRestoreRopOf, canReviewOf, executorOnlyOf, isControlled, practiceOnManager, submitsForReview } from './control';
import { canRestoreRopOf, canReviewOf, executorOnlyOf, isControlled, practiceOnManager, ropTaskStatus, submitsForReview } from './control';
import { isAddressTaskMarker } from '@/features/big-deals-kanban/gasbeton/rules';

export type { TaskViewer } from './control';
import type { TaskViewer } from './control';

export function viewerOf(session: SessionUser): TaskViewer {
  return { bitrixId: session.bitrixUserId ? String(session.bitrixUserId) : null, userId: session.id, canManage: hasPerm(session, 'action.tasker.assign'), isSuperadmin: !!session.isSuperadmin };
}

/** Менять статус/завершать: исполнитель — всегда; с правом «ставить задачи» — постановщик (кто нажал / от чьего
 *  имени), РОП и директор менеджера. Менеджер — объект задачи — только смотрит (правка 23.11). */
export function canChangeStatusOf(r: TaskRow, v: TaskViewer): boolean {
  if (v.bitrixId && r.executor_bitrix_id === v.bitrixId) return true;
  // Задача с контролем (и «Задача РОПу»): сдаёт и пишет отчёт только исполнитель, остальные — приёмка (Попов 21.12).
  if (executorOnlyOf(r)) return false;
  // Суперадмин — разбор и исправление ошибок (аудит UX 23.11, раунд 2: у Admin в карточке не было ни одного действия).
  // Не если он сам менеджер-объект задачи. В Битрикс статус уходит от вебхука (у админа может не быть Bitrix ID).
  if (v.isSuperadmin && v.bitrixId !== r.manager_bitrix_id) return true;
  if (!v.canManage) return false;
  if (r.creator_user_id === v.userId) return true;
  return !!v.bitrixId && v.bitrixId !== r.manager_bitrix_id
    && (r.creator_bitrix_id === v.bitrixId || r.rop_bitrix_id === v.bitrixId || r.director_bitrix_id === v.bitrixId);
}

// Даты как текст — без сдвига часового пояса при чтении date-колонок.
export const TASK_COLUMNS = `t.*, t.period_from::text AS period_from, t.period_to::text AS period_to, t.control_date::text AS control_date`;

const OPEN_BITRIX = 'COALESCE(t.bitrix_status, 2) NOT IN (5, 7)';
/** Задача «открыта» для лимитов: не отменена, не закрыта в Битриксе, без вердикта. У задачи по сделке вердикт —
 *  итог автопроверки к сроку, а не закрытие: пока она не закрыта в Битриксе, она открыта (баг 01.12, см. deriveStatus). */
export const OPEN_TASK_SQL = `t.cancelled_at IS NULL AND (t.verdict IS NULL OR t.kind = 'deal') AND ${OPEN_BITRIX}`;

/** С этого дня закрытие требует отчёта (правка 23.11) — старые задачи без отчёта красным не метим. */
const NO_REPORT_SINCE = Date.parse('2026-11-24T00:00:00+03:00');

export function deriveStatus(
  bitrixStatus: number | null, verdict: TaskerVerdict | null, controlDate: string, today = mskToday(), kind: TaskerTaskKind | null = null,
  controlled = kind === 'deal',
): TaskerStatus {
  const s = bitrixStatus ?? 2;
  // «Практика» с контролем (03.12, task_control): исполнитель сдал → «Ждёт контроля», пока постановщик не примет.
  if (controlled && kind !== 'deal' && s === 4) return 'review';
  // Задача по сделке с контролем постановщика (02.12, TASK_CONTROL='Y'): менеджер завершил → 4 «ждёт контроля» —
  // это не закрытие, а «ждёт приёмки» постановщиком/РОПом (Принять / Возобновить в карточке). Вердикт автопроверки
  // к сроку этого не меняет — задачу ещё не приняли.
  if (kind === 'deal' && s === 4) return 'review';
  // «Задача РОПу» (331): замера нет — закрыта и принята = «Завершена», без «На замере»; сдана = «Ждёт контроля».
  if (kind === 'rop') return ropTaskStatus(s);
  // Задача по сделке: вердикт ставит автопроверка К СРОКУ (checkDealsDue), даже если менеджер задачу не закрывал.
  // Раньше любой вердикт = «result» — незакрытые задачи по сделкам падали в «Выполнено» через час после постановки
  // (жалоба 01.12). Теперь «result» у сделки — только когда задача закрыта в Битриксе; открытая остаётся в работе
  // (просроченная — «На сегодня»), вердикт виден чипом.
  if (verdict && (kind !== 'deal' || s === 5 || s === 7)) return 'result';
  // 4 «ждёт контроля» у практики/теории без флага контроля — только старые (до правки 23.11): исполнитель уже сдал — завершённая.
  if (s === 5 || s === 7 || s === 4) return controlDate > today ? 'measuring' : 'done';
  if (s === 3) return 'in_progress';
  return 'new';
}

const num = (v: string | number | null | undefined): number | null => (v === null || v === undefined || v === '' ? null : Number(v));
const isoOf = (d: Date | string | null | undefined): string | null => (d ? new Date(d).toISOString() : null);

export function mapTask(
  r: TaskRow, metrics: Map<string, TaskerMetricDef>, groupId: number | null,
  live?: { at: number; byId: Map<number, { status: number; closedDate: string | null; statusChangedAt?: string | null }> } | null, viewer?: TaskViewer | null,
): TaskerTask {
  const m = metrics.get(r.metric_id);
  const bxId = num(r.bitrix_task_id);
  const lv = bxId && live ? live.byId.get(bxId) : undefined;
  // Строка, изменённая из Монолитики после снимка Битрикса, — свежее снимка.
  const useLive = lv && new Date(r.updated_at).getTime() <= live!.at;
  const bitrixStatus = useLive ? lv!.status : r.bitrix_status;
  const closedAt = useLive ? lv!.closedDate : isoOf(r.closed_at);
  const status = deriveStatus(bitrixStatus, r.verdict, r.control_date, undefined, r.kind, isControlled(r));
  const deadlineIso = new Date(r.deadline).toISOString();
  const initialIso = r.deadline_initial ? new Date(r.deadline_initial).toISOString() : null;
  const closed = status === 'done' || status === 'measuring' || status === 'result';
  const closedMs = closedAt ? Date.parse(closedAt) : Date.parse(new Date(r.updated_at).toISOString());
  // Снятая задача («Убрать из очереди», задача 278) — не «без отчёта»: её закрыли мы, причина — в done_note.
  const noReport = closed && !r.cancelled_at && !r.done_note && (r.kind ?? 'practice') !== 'deal' && closedMs >= NO_REPORT_SINCE;
  return {
    id: Number(r.id),
    bitrixTaskId: bxId,
    bitrixUrl: bxId ? bitrixTaskUrl(bxId, groupId) : null,
    syncState: r.sync_state,
    syncError: r.sync_error,
    title: r.title,
    body: r.body,
    kind: r.kind ?? 'practice',
    executorBitrixId: r.executor_bitrix_id ?? null,
    assignee: r.executor_bitrix_id ? { id: Number(r.executor_bitrix_id), name: r.executor_name ?? `#${r.executor_bitrix_id}` } : null,
    manager: { id: Number(r.manager_bitrix_id), name: r.manager_name ?? `#${r.manager_bitrix_id}` },
    rop: r.rop_bitrix_id ? { id: Number(r.rop_bitrix_id), name: r.rop_name ?? `#${r.rop_bitrix_id}` } : null,
    director: r.director_bitrix_id ? { id: Number(r.director_bitrix_id), name: r.director_name ?? `#${r.director_bitrix_id}` } : null,
    creator: { id: Number(r.creator_bitrix_id ?? 0), name: r.creator_name ?? '—' },
    departmentName: r.dept_name,
    metricId: r.metric_id,
    metricLabel: m?.label ?? r.metric_id,
    metricGroup: m?.group ?? 'conversion',
    higherIsBetter: m?.higherIsBetter ?? true,
    format: m?.format ?? 'number',
    period: { from: r.period_from, to: r.period_to },
    measurePeriod: measureWindow(new Date(r.created_at).toISOString(), r.control_date),
    snapshot: r.snapshot,
    target: num(r.target),
    templateId: r.template_id,
    deadline: deadlineIso,
    taskControl: isControlled(r),
    // «На доработку» (318): РОП вернул, исполнитель ещё не сдал заново. Только у открытой задачи не на контроле.
    returnedAt: r.returned_at && (status === 'new' || status === 'in_progress') ? isoOf(r.returned_at) : null,
    returnedBy: r.returned_at ? r.returned_by ?? null : null,
    returnComment: r.returned_at ? r.return_comment ?? null : null,
    submitsForReview: !!viewer && submitsForReview(r, viewer.bitrixId),
    objectAddress: isAddressTaskMarker(r.marker)
      ? { prefill: ((r as { deal_snapshot?: { objectAddressPrefill?: string | null } | null }).deal_snapshot?.objectAddressPrefill) ?? null }
      : null,
    // «Практика» на менеджере (07.12): плашка «Вернуть РОПа» в окне задачи.
    practiceOnManager: practiceOnManager(r)
      ? { inBitrix: (r.bitrix_responsible_id ?? null) === r.manager_bitrix_id, canFix: !!viewer && canRestoreRopOf(r, viewer) }
      : null,
    deadlineInitial: initialIso,
    postponedWorkDays: initialIso ? workDaysBetween(initialIso, deadlineIso) : null,
    durationMin: r.duration_min,
    slotStart: isoOf(r.slot_start),
    slotEnd: isoOf(r.slot_end),
    controlDate: r.control_date,
    status,
    bitrixStatus: bitrixStatus ?? null,
    closedAt,
    doneNote: r.done_note ?? null,
    doneAt: isoOf(r.done_at),
    // «Ждёт контроля» с какого момента (собрание 10.12, п.2): смена статуса на 4 в Битриксе (живой снимок), иначе момент
    // сдачи из Монолитики (done_at ставит «Сдать на проверку»). Ни того, ни другого — не показываем.
    reviewSince: status === 'review' ? ((lv?.status === 4 ? lv.statusChangedAt : null) ?? isoOf(r.done_at)) : null,
    doneBy: r.done_by ?? null,
    noReport,
    canReport: noReport && !!viewer && canChangeStatusOf(r, viewer),
    // Задача по сделке с вердиктом автопроверки, но не закрытая — её ещё можно завершить (баг 01.12).
    canChangeStatus: (!r.verdict || (r.kind === 'deal' && status !== 'result')) && status !== 'review' && !!viewer && canChangeStatusOf(r, viewer),
    canReview: !!viewer && status !== 'result' && canReviewOf(r, viewer),
    verdict: r.verdict,
    measuredValue: num(r.measured_value),
    measuredAt: r.verdict ? isoOf(r.measured_at) : null,
    sessionId: num(r.session_id),
    trainingEventId: num(r.training_event_id),
    trainingMissedAt: r.training_missed_at && !closed ? isoOf(r.training_missed_at) : null,
    checklist: r.checklist ?? [],
    dealId: num(r.deal_id),
    deal: r.kind === 'deal' ? r.deal_snapshot ?? null : null,
    dealResult: r.kind === 'deal' && r.verdict ? (r.measured_snapshot as TaskerDealSnapshot | null) ?? null : null,
    createdAt: new Date(r.created_at).toISOString(),
    mine: !!viewer && ((!!viewer.bitrixId && r.executor_bitrix_id === viewer.bitrixId) || r.creator_user_id === viewer.userId),
  };
}

/** SQL-условие видимости: свой срез менеджеров (менеджер видит задачи про себя — на чтение) + то, что поставил
 *  сам / где исполнитель (РОП, тренер) / РОП / директор / наблюдатель (AUDITORS). */
export function visibilitySql(scope: SessionScope, session: SessionUser, params: unknown[]): string {
  if (scope.kind === 'all') return 'TRUE';
  params.push([...scope.managerIds]);
  const a = `t.manager_bitrix_id = ANY($${params.length}::text[])`;
  params.push(session.id);
  const b = `t.creator_user_id = $${params.length}`;
  if (!session.bitrixUserId) return `(${a} OR ${b})`;
  params.push(session.bitrixUserId);
  const me = `$${params.length}`;
  return `(${a} OR ${b} OR t.manager_bitrix_id = ${me} OR t.rop_bitrix_id = ${me} OR t.director_bitrix_id = ${me}
    OR t.executor_bitrix_id = ${me} OR t.creator_bitrix_id = ${me} OR ${me} = ANY(t.auditor_ids))`;
}

/**
 * «Очистить Выполнено у всех» (собрание 10.12): с ДОСКИ уходят задачи, которые к отсечке уже закрыты («Выполнено»/итог):
 * закрыты в Битриксе до отсечки ИЛИ замерены до неё, и при этом дата замера/проверки прошла ещё до дня отсечки — задача
 * «На замере» с будущей датой остаётся. Открытые, «ждёт контроля», переоткрытые (closed_at сбрасывается) и закрытые после
 * отсечки — остаются. Ничего не удаляется; Неделя/Сегодня/аналитика/окно задачи (?ids=) не фильтруются.
 */
export function boardDoneClearedSql(at: string, params: unknown[]): string {
  params.push(at);
  const p = `$${params.length}::timestamptz`;
  return `NOT (t.control_date < (${p} AT TIME ZONE 'Europe/Moscow')::date
    AND ((t.closed_at IS NOT NULL AND t.closed_at <= ${p}) OR (t.verdict IS NOT NULL AND t.measured_at <= ${p})))`;
}

export async function listTasks(session: SessionUser, scope: SessionScope, q: TaskerTasksQuery & { ids?: number[] }): Promise<TaskerTask[]> {
  const params: unknown[] = [];
  const where = ['t.cancelled_at IS NULL', visibilitySql(scope, session, params)];
  if (q.ids?.length) { params.push(q.ids); where.push(`t.id = ANY($${params.length}::bigint[])`); }
  if (q.managerId) { params.push(String(q.managerId)); where.push(`t.manager_bitrix_id = $${params.length}`); }
  if (q.ropId) { params.push(String(q.ropId)); where.push(`t.rop_bitrix_id = $${params.length}`); }
  if (q.metricId) { params.push(q.metricId); where.push(`t.metric_id = $${params.length}`); }
  if (q.mine === 'created') { params.push(session.id); where.push(`t.creator_user_id = $${params.length}`); }
  if (q.mine === 'watch') {
    params.push(session.bitrixUserId ?? '-');
    where.push(`(t.director_bitrix_id = $${params.length} OR t.rop_bitrix_id = $${params.length} OR t.executor_bitrix_id = $${params.length} OR $${params.length} = ANY(t.auditor_ids))`);
  }
  // Окно для «Недели»/«Сегодня»: задача попадает, если слот, срок или дата замера — в окне,
  // либо (для «Сегодня») она просрочена и ещё открыта.
  if (q.from || q.to) {
    params.push(q.from ?? '1970-01-01'); const f = `$${params.length}::date`;
    params.push(q.to ?? '2999-12-31'); const t = `$${params.length}::date`;
    const inWin = (col: string) => `((${col} AT TIME ZONE 'Europe/Moscow')::date BETWEEN ${f} AND ${t})`;
    const overdue = q.view === 'today' ? ` OR (${OPEN_TASK_SQL} AND (t.deadline AT TIME ZONE 'Europe/Moscow')::date < ${f})` : '';
    where.push(`(${inWin('t.slot_start')} OR ${inWin('t.deadline')} OR (t.control_date BETWEEN ${f} AND ${t})${overdue})`);
  } else if (q.view === 'board') {
    // Доска: всё открытое + итоги за последние 60 дней (при «Выполнено за 90 дней» — за 90).
    params.push(Math.max(60, q.doneDays ?? 0)); const keep = `make_interval(days => $${params.length}::int)`;
    where.push(`(t.verdict IS NULL OR t.measured_at > now() - ${keep})`);
    if (q.doneDays) where.push(boardDoneWindowSql(q.doneDays, params));
  }
  const [settings, metrics] = await Promise.all([loadSettings(), loadMetricDefs()]);
  if (q.view === 'board' && !q.from && !q.to && !q.ids?.length && !q.doneDays && settings.boardDoneClearedAt) {
    where.push(boardDoneClearedSql(settings.boardDoneClearedAt, params));
  }
  const r = await systemDb().query<TaskRow>(
    `SELECT ${TASK_COLUMNS} FROM tasker_tasks t WHERE ${where.join(' AND ')} ORDER BY t.deadline, t.id LIMIT 2000`, params,
  );
  const mm = new Map(metrics.map(m => [m.id, m]));
  const live = r.rows.some(x => x.bitrix_task_id) ? await loadLiveTasks(settings.groupId) : null;
  const viewer = viewerOf(session);
  const tasks = r.rows.map(x => mapTask(x, mm, settings.groupId, live, viewer));
  // Вкладка «на ком задача» (17.12): Менеджеры / РОПы / Логистика.
  const sets = await loadGroupSets();
  r.rows.forEach((x, i) => { tasks[i].group = taskGroup({ kind: x.kind, managerId: String(x.manager_bitrix_id), executorId: x.executor_bitrix_id ? String(x.executor_bitrix_id) : null }, sets); });
  // «Сейчас» для карточки — из прогретого кэша (warm.ts), без ожидания отчёта.
  const cur = await readCurrent(tasks.filter(t => !t.verdict).map(t => ({ id: t.id, createdAt: t.createdAt }))).catch(() => new Map());
  for (const t of tasks) t.current = cur.get(t.id) ?? null;
  return tasks;
}

export async function getTaskRow(id: number): Promise<TaskRow | null> {
  const r = await systemDb().query<TaskRow>(`SELECT ${TASK_COLUMNS} FROM tasker_tasks t WHERE t.id = $1 AND t.cancelled_at IS NULL`, [id]);
  return r.rows[0] ?? null;
}

export async function getTask(id: number, viewer?: TaskViewer | null): Promise<TaskerTask | null> {
  const row = await getTaskRow(id);
  if (!row) return null;
  const [settings, metrics] = await Promise.all([loadSettings(), loadMetricDefs()]);
  return mapTask(row, new Map(metrics.map(m => [m.id, m])), settings.groupId, null, viewer);
}

// ── Сессии ──────────────────────────────────────────────────────────────────

interface SessionRow {
  id: string; rop_bitrix_id: string; metric_id: string; slot_start: Date; duration_min: number; calendar_event_id: string | null;
  task_ids: string[] | null; managers: { id: string; name: string | null }[] | null; rop_name: string | null;
  held_at: Date | null; held_by: string | null;
}

export async function listSessions(
  session: SessionUser, scope: SessionScope,
  q: { ropId?: number | null; metricId?: string | null; from?: string | null; to?: string | null; ids?: number[] },
): Promise<TaskerSession[]> {
  const params: unknown[] = [];
  const where: string[] = [];
  if (q.ids) { params.push(q.ids); where.push(`s.id = ANY($${params.length}::bigint[])`); }
  if (q.ropId) { params.push(String(q.ropId)); where.push(`s.rop_bitrix_id = $${params.length}`); }
  if (q.metricId) { params.push(q.metricId); where.push(`s.metric_id = $${params.length}`); }
  if (q.from) { params.push(q.from); where.push(`(s.slot_start AT TIME ZONE 'Europe/Moscow')::date >= $${params.length}::date`); }
  if (q.to) { params.push(q.to); where.push(`(s.slot_start AT TIME ZONE 'Europe/Moscow')::date <= $${params.length}::date`); }
  // Видимость: сессия видна, если видна хоть одна её задача или ты её РОП/создатель.
  const vis = scope.kind === 'all' ? 'TRUE' : (() => {
    params.push([...scope.managerIds]);
    const a = `EXISTS (SELECT 1 FROM tasker_tasks v WHERE v.session_id = s.id AND v.cancelled_at IS NULL AND v.manager_bitrix_id = ANY($${params.length}::text[]))`;
    params.push(session.bitrixUserId ?? '-'); const me = `$${params.length}`;
    params.push(session.id); const uid = `$${params.length}`;
    return `(${a} OR s.rop_bitrix_id = ${me} OR s.created_by = ${uid})`;
  })();
  where.push(vis);
  const r = await systemDb().query<SessionRow>(
    `SELECT s.id, s.rop_bitrix_id, s.metric_id, s.slot_start, s.duration_min, s.calendar_event_id, s.held_at, s.held_by,
            (SELECT max(t.rop_name) FROM tasker_tasks t WHERE t.session_id = s.id AND t.rop_bitrix_id = s.rop_bitrix_id) AS rop_name,
            (SELECT array_agg(t.id ORDER BY t.id) FROM tasker_tasks t WHERE t.session_id = s.id AND t.cancelled_at IS NULL) AS task_ids,
            (SELECT json_agg(DISTINCT jsonb_build_object('id', t.manager_bitrix_id, 'name', t.manager_name))
               FROM tasker_tasks t WHERE t.session_id = s.id AND t.cancelled_at IS NULL) AS managers
       FROM tasker_sessions s WHERE ${where.join(' AND ')} ORDER BY s.slot_start LIMIT 500`, params,
  );
  const [metricDefs, settings, dir] = await Promise.all([loadMetricDefs(), loadSettings(), getEmployeeDirectory()]);
  const metrics = new Map(metricDefs.map(m => [m.id, m]));
  return r.rows.map(s => ({
    id: Number(s.id),
    rop: { id: Number(s.rop_bitrix_id), name: s.rop_name ?? `#${s.rop_bitrix_id}` },
    metricId: s.metric_id,
    metricLabel: metrics.get(s.metric_id)?.label ?? s.metric_id,
    slotStart: new Date(s.slot_start).toISOString(),
    durationMin: s.duration_min,
    calendarEventId: num(s.calendar_event_id),
    taskIds: (s.task_ids ?? []).map(Number),
    managers: (s.managers ?? []).map(x => ({ id: Number(x.id), name: x.name ?? `#${x.id}` })),
    heldAt: isoOf(s.held_at),
    heldBy: s.held_by,
    canManage: canManageSession(session, settings, dir, s.rop_bitrix_id),
  }));
}

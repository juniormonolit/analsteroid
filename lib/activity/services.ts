// «Большой брат» — маппинг мутаций сервисов (Задачник, канбан больших, канбан логистов) в mono_action.
// Роуты зовут одну функцию после успешного действия: `void logXxx(session, …)` — не ждём, не бросает.
// Канбан повторки сюда НЕ пишет: у него свой журнал repeat_kanban_events (читается адаптером, kind='kanban').
// Исходная операция сервиса — всегда в payload.op, чтобы читатели могли уточнить действие.
import type { SessionUser } from '@/lib/auth/session';
import { logActivity } from './log';
import type { MonoAction } from './types';
import { isReportSection, sectionOfPath } from './section';

type S = SessionUser | null | undefined;
type TaskLike = { id: number; bitrixTaskId?: number | null; dealId?: number | null; manager?: { id: number } | null };

/** Откуда поставлена задача: from = report_row | drilldown_deal | manager_card | tasker | <раздел>; report_section — отчёт. */
export function taskOrigin(path: unknown, via: 'metric' | 'deal'): { from: string; report_section: string | null } {
  const section = typeof path === 'string' && path.startsWith('/') ? sectionOfPath(path.slice(0, 300)) : null;
  if (!section) return { from: 'unknown', report_section: null };
  if (isReportSection(section)) return { from: via === 'deal' ? 'drilldown_deal' : 'report_row', report_section: section };
  if (section === 'manager') return { from: 'manager_card', report_section: null };
  if (section === 'tasker') return { from: 'tasker', report_section: null };
  return { from: section, report_section: null };
}

// ── Задачник ─────────────────────────────────────────────────────────────────────────────

/** POST /api/tasker/tasks и /api/tasker/deal-tasks: по событию на созданную задачу. */
export async function logTaskerCreated(s: S, created: TaskLike[], via: 'metric' | 'deal', originPath?: unknown): Promise<void> {
  const o = taskOrigin(originPath, via);
  await Promise.all(created.slice(0, 50).map(t => logActivity(s, {
    kind: 'mono_action', section: 'tasker', action: 'task_create', entityType: 'tasker_task', entityId: t.id,
    dealId: t.dealId ?? null,
    payload: {
      op: via === 'deal' ? 'create_deal_task' : 'create', bitrix_task_id: t.bitrixTaskId ?? null,
      origin: { ...o, target_manager_id: t.manager?.id != null ? String(t.manager.id) : null },
    },
  })));
}

/** PATCH /api/tasker/tasks/:id — статус / слот / срок. */
export async function logTaskerPatched(s: S, task: TaskLike, body: unknown): Promise<void> {
  const b = (body ?? {}) as { status?: string; slot?: unknown; deadline?: unknown; review?: { action?: string } };
  const action: MonoAction = b.status === 'done' || b.review?.action === 'accept' ? 'task_close'
    : b.status ? 'task_update'
    : b.deadline !== undefined || b.slot !== undefined ? 'task_reschedule' : 'task_update';
  await logActivity(s, {
    kind: 'mono_action', section: 'tasker', action, entityType: 'tasker_task', entityId: task.id, dealId: task.dealId ?? null,
    payload: { op: b.review ? `review:${b.review.action ?? '?'}` : b.status ? `status:${b.status}` : b.deadline !== undefined ? 'deadline' : b.slot !== undefined ? 'slot' : 'patch', bitrix_task_id: task.bitrixTaskId ?? null },
  });
}

/** PATCH /api/tasker/sessions/:id — сессия разбора (done / undone / reschedule). */
export async function logTaskerSession(s: S, id: number, body: unknown): Promise<void> {
  const op = String((body as { action?: unknown } | null)?.action ?? 'patch');
  await logActivity(s, {
    kind: 'mono_action', section: 'tasker', action: op === 'reschedule' ? 'task_reschedule' : op === 'done' ? 'task_close' : 'task_update',
    entityType: 'tasker_session', entityId: id, payload: { op: `session:${op}` },
  });
}

/** Собрания Задачника: create / update / cancel. */
export async function logTaskerMeeting(s: S, id: number, op: 'create' | 'update' | 'cancel'): Promise<void> {
  await logActivity(s, {
    kind: 'mono_action', section: 'tasker', action: op === 'create' ? 'task_create' : op === 'cancel' ? 'task_delete' : 'task_update',
    entityType: 'tasker_meeting', entityId: id, payload: { op: `meeting:${op}` },
  });
}

// ── Канбан больших чеков ─────────────────────────────────────────────────────────────────

const BIG_ACTIONS: Record<string, MonoAction> = {
  move: 'deal_move', reassign: 'task_update', participants: 'task_update', comment: 'task_comment',
  related_comment: 'task_comment', accept: 'task_close', approve: 'task_close', complete: 'task_close',
  return: 'task_return', renew: 'task_create', deadline: 'task_reschedule', deal_stage: 'deal_update',
};

/** POST /api/big-deals-kanban/action. payload.text — текст комментария / возврата / приёмки (первые 500 знаков,
 *  «День РОПа» склеивает «комментарий + возврат» в одну строку с текстом, собрание 30.11); payload.to — кому назначил
 *  (reassign — выбранный, move — авто-назначение ответственного по сделке). У move с 01.12 ещё from (колонка до переноса),
 *  column (куда) и unassigned (задача висела на постановщике/нажавшем): «День РОПа» считает раздачу карточки постановкой. */
export async function logBigAction(s: S, body: {
  type: string; taskId?: unknown; column?: unknown; toColumn?: unknown; comment?: unknown; text?: unknown; responsibleId?: unknown;
}, dealId?: number | null, run?: { from: string | null; unassigned: boolean; assignedTo: string | null; stage?: { from: string; to: string } }): Promise<void> {
  const raw = typeof body.text === 'string' ? body.text : typeof body.comment === 'string' ? body.comment : '';
  const text = raw.trim().slice(0, 500);
  const picked = body.type === 'reassign' && /^\d{1,10}$/.test(String(body.responsibleId ?? '')) ? String(body.responsibleId) : null;
  const to = picked ?? run?.assignedTo ?? null;
  const move = body.type === 'move' && run
    ? { from: run.from, column: typeof body.column === 'string' ? body.column : null, unassigned: run.unassigned }
    : {};
  await logActivity(s, {
    kind: 'mono_action', section: 'big_deals', action: BIG_ACTIONS[body.type] ?? 'other',
    entityType: 'bitrix_task', entityId: Number(body.taskId) || null, dealId: dealId ?? null,
    payload: { op: body.type, ...(text ? { text } : {}), ...(to ? { to } : {}), ...move,
      // Смена стадии сделки (07.12): коды стадий Битрикса до/после.
      ...(body.type === 'deal_stage' && run?.stage ? { stage_from: run.stage.from, stage_to: run.stage.to } : {}) },
  });
}

/** Прочие мутации канбана больших: массовое закрытие, комментарий к карточке. */
export async function logBigOther(s: S, op: 'mass_close' | 'note', p: { taskId?: number | null; count?: number | null } = {}): Promise<void> {
  await logActivity(s, {
    kind: 'mono_action', section: 'big_deals', action: op === 'mass_close' ? 'task_close' : 'task_comment',
    entityType: p.taskId ? 'bitrix_task' : null, entityId: p.taskId ?? null, payload: { op, ...(p.count != null ? { count: p.count } : {}) },
  });
}

// ── Канбан логистов ──────────────────────────────────────────────────────────────────────

const LOGIST_ACTIONS: Record<string, MonoAction> = {
  update_draft: 'request_update', send: 'request_create', take: 'request_assign', release: 'request_assign',
  transfer: 'request_assign', reassign: 'request_assign', answer: 'request_update', withdraw_offer: 'request_update',
  return: 'request_update', accept: 'request_update', cancel: 'request_update', add_items: 'request_update',
  create_draft: 'request_create', message: 'task_comment',
};

/** Действие с запросом логисту (action / PATCH черновика / сообщение / создание). */
export async function logLogist(s: S, op: string, requestId: number | null | undefined, dealId?: number | null): Promise<void> {
  await logActivity(s, {
    kind: 'mono_action', section: 'logist', action: LOGIST_ACTIONS[op] ?? 'other',
    entityType: 'logist_request', entityId: requestId ?? null, dealId: dealId ?? null, payload: { op },
  });
}

// «Ничьи задачи» (просьба РОПа 14.12: «по отдельной кнопке выводились все задачи по тем аккаунтам, на которых сейчас
// никто не работает, чтобы оттуда раскидывать задачи на активных работающих»).
//
// Ничья = открытая задача проекта «Повторные продажи» (118: новая, ждёт, выполняется, отложена — сданные на проверку
// уже на постановщике), чей ответственный сейчас не работает:
//   • bitrix_off — деактивирован в Битриксе (живой user.get — тот же снимок, что у Увольнятора, кэш 10 мин);
//   • org_off    — в оргструктуре (sa.org_resolved_hierarchy) есть, но ни одной активной строки;
//   • not_in_org — в оргструктуре его нет вовсе и в sa.employees он не активен (учётка-заглушка без человека).
// Критерий «работает» — как у Увольнятора и «И сменить менеджера» (features/dismissal/engine/users.ts): активная строка
// оргструктуры И активен в Битриксе.
//
// Видимость: РОП — задачи ответственных, чей последний отдел по оргструктуре в его зоне (ropScope, с потомками);
// ответственного без отдела видит только полный доступ. Получатели — действующие менеджеры зоны (полный доступ —
// все действующие).
//
// Передача (assignOrphan) — тот же путь, что Увольнятор (execute.ts: execTask): tasks.task.get → ответственный всё ещё
// тот же и задача открыта → tasks.task.update RESPONSIBLE_ID (+ CREATED_BY = нажавший, если постановщик тоже не
// работает — иначе сданную задачу некому принять) → проверка чтением. Сделка задачи всё ещё на том же неработающем —
// её менеджер меняется БП 171 «Сменить ответственного» (как «И сменить менеджера», при включённой настройке), карточка
// заказчика переезжает к новому сразу (журнал manager_reassigned, reassigns.ts). В чат задачи — сообщение от нажавшего.
import { analyticsDb } from '@/lib/db/clients';
import { CLIENT_KEY_SQL } from '@/features/customers/engine/clientKey';
import { getCachedClientNames } from '@/lib/bitrix/clientNames';
import { userDirectory } from '@/features/dismissal/engine/users';
import type { RopScope } from '@/features/tv/engine/access';
import { REPEAT_PROJECT_GROUP_ID } from './config';
import { DealCreateError, postToTaskChat, read, startReassign, taskWebhook, writeOnce } from './createDeal';

import { orphanReason, type OrphanList, type OrphanOwner, type OrphanTask } from './orphansShared';
export { orphanReason, type OrphanList, type OrphanOwner, type OrphanReason, type OrphanTask } from './orphansShared';

/** Открытые статусы, где задача на ответственном (4 «ждёт контроля» — уже на постановщике). */
const OPEN = [1, 2, 3, 6];

interface Row {
  task_id: string; title: string | null; status: number; deadline_at: Date | null; created_at: Date | null;
  responsible_id: string; responsible_name: string | null; created_by: string | null;
  deal_id: string | null; deal_title: string | null; deal_mgr: string | null; client_key: string | null;
  org_name: string | null; org_dept_id: string | null; org_dept: string | null; org_active: boolean | null; emp_active: boolean | null;
}

async function loadRows(): Promise<Row[]> {
  const r = await analyticsDb().query<Row>(
    `WITH t AS (
       SELECT t.task_id, t.title, t.status, t.deadline_at, t.created_at, t.responsible_id, t.responsible_name, t.created_by, t.deal_id
         FROM sa.bitrix_task_current t
        WHERE t.group_id = $1 AND NOT t.is_deleted AND t.status = ANY($2::int[]) AND coalesce(t.responsible_id, 0) > 0),
     o AS (
       SELECT DISTINCT ON (manager_bitrix_user_id) manager_bitrix_user_id AS id, manager_name, department_id::text AS dept_id,
              department_name, bool_or(is_active) OVER (PARTITION BY manager_bitrix_user_id) AS active
         FROM sa.org_resolved_hierarchy WHERE manager_bitrix_user_id IS NOT NULL
        ORDER BY manager_bitrix_user_id, is_active DESC)
     SELECT t.task_id::text, t.title, t.status, t.deadline_at, t.created_at, t.responsible_id::text, t.responsible_name,
            t.created_by::text, t.deal_id::text, d.deal_name AS deal_title, d.current_manager_id::text AS deal_mgr,
            CASE WHEN d.deal_id IS NOT NULL THEN (${CLIENT_KEY_SQL}) END AS client_key,
            o.manager_name AS org_name, o.dept_id AS org_dept_id, o.department_name AS org_dept, o.active AS org_active,
            (SELECT bool_or(e.is_active) FROM sa.employees e WHERE e.bitrix_id::text = t.responsible_id::text) AS emp_active
       FROM t
       LEFT JOIN sa.deals d ON d.deal_id = t.deal_id
       LEFT JOIN o ON o.id = t.responsible_id::text`,
    [REPEAT_PROJECT_GROUP_ID, OPEN],
  );
  return r.rows;
}

async function bitrixActiveMap(): Promise<Map<string, boolean> | null> {
  const dir = await userDirectory().catch(e => { console.warn('[repeat-kanban] ничьи: пользователи Битрикса:', e instanceof Error ? e.message : e); return null; });
  return dir ? new Map(dir.map(u => [String(u.bitrixId), u.active])) : null;
}

/** Проверка «этот человек не работает» для постановщиков: та же причина, что у ответственных. */
export async function notWorkingCheck(): Promise<(id: string) => boolean> {
  const [org, bx] = await Promise.all([
    analyticsDb().query<{ id: string; active: boolean; emp: boolean | null }>(
      `SELECT o.manager_bitrix_user_id AS id, bool_or(o.is_active) AS active,
              (SELECT bool_or(e.is_active) FROM sa.employees e WHERE e.bitrix_id::text = o.manager_bitrix_user_id) AS emp
         FROM sa.org_resolved_hierarchy o WHERE o.manager_bitrix_user_id IS NOT NULL GROUP BY 1`,
    ).then(r => new Map(r.rows.map(x => [x.id, x]))).catch(() => null),
    bitrixActiveMap(),
  ]);
  return (id: string) => {
    if (!org) return bx ? bx.get(id) === false : false;
    const o = org.get(id);
    return orphanReason({ orgActive: o ? o.active : null, empActive: o ? o.emp : null, bitrixActive: bx ? (bx.get(id) ?? false) : undefined }) !== null;
  };
}

function inScope(scope: RopScope, deptId: string | null, ownerId: string): boolean {
  if (scope.full) return true;
  if (scope.selfOnly) return false; // менеджер без зоны — не раскидывает
  return !!deptId && !!scope.allowedDeptIds?.has(deptId) && ownerId !== '';
}

/** Ничьи задачи в зоне и кому их можно отдать. recipients — действующие менеджеры зоны (вызывающий передаёт). */
export async function listOrphans(scope: RopScope, recipients: { id: string; name: string }[]): Promise<OrphanList> {
  const [rows, bx] = await Promise.all([loadRows(), bitrixActiveMap()]);
  const owners = new Map<string, OrphanOwner>();
  const tasks: OrphanTask[] = [];
  for (const x of rows) {
    const reason = orphanReason({ orgActive: x.org_active, empActive: x.emp_active, bitrixActive: bx ? (bx.get(x.responsible_id) ?? false) : undefined });
    if (!reason || !inScope(scope, x.org_dept_id, x.responsible_id)) continue;
    const o = owners.get(x.responsible_id) ?? {
      id: x.responsible_id, name: x.org_name || x.responsible_name || `#${x.responsible_id}`, department: x.org_dept, reason, tasks: 0,
    };
    o.tasks++;
    owners.set(x.responsible_id, o);
    tasks.push({
      taskId: Number(x.task_id), title: x.title ?? '', status: x.status,
      deadlineAt: x.deadline_at ? new Date(x.deadline_at).toISOString() : null,
      createdAt: x.created_at ? new Date(x.created_at).toISOString() : null,
      dealId: x.deal_id ? Number(x.deal_id) : null, dealTitle: x.deal_title,
      dealOnOwner: !!x.deal_id && x.deal_mgr === x.responsible_id,
      clientKey: x.client_key, clientName: null, ownerId: x.responsible_id,
    });
  }
  const keys = [...new Set(tasks.map(t => t.clientKey).filter((k): k is string => !!k))];
  const names = keys.length ? await getCachedClientNames(keys).catch(() => new Map<string, string | null>()) : new Map<string, string | null>();
  for (const t of tasks) t.clientName = (t.clientKey && names.get(t.clientKey)) || null;
  // Просроченные сверху, дальше — старые.
  tasks.sort((a, b) => (a.deadlineAt ?? '9').localeCompare(b.deadlineAt ?? '9') || (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
  const working = bx ? recipients.filter(m => bx.get(m.id) !== false) : recipients;
  return {
    owners: [...owners.values()].sort((a, b) => b.tasks - a.tasks || a.name.localeCompare(b.name, 'ru')),
    tasks,
    recipients: working,
  };
}

export class OrphanError extends Error {}

export interface AssignResult {
  taskId: number;
  ok: boolean;
  detail: string;
  /** Сделка сменила менеджера (БП 171) — для журнала и переноса карточки. */
  dealReassigned?: { dealId: number; from: string; to: string; clientKey: string | null; workflowId: string };
}

interface BxTask { id?: string; status?: string; responsibleId?: string; createdBy?: string; groupId?: string }
const num = (v: unknown) => Number(v) || 0;

/**
 * Передать одну ничью задачу. task — строка из listOrphans той же зоны (проверку зоны делает вызывающий).
 * reassignDeal — настройка канбана «И сменить менеджера» включена.
 */
export async function assignOrphan(input: {
  task: OrphanTask; to: string; actorId: string | null; actorName: string; ownerName: string; reassignDeal: boolean; creatorOrphan: (id: string) => boolean;
}): Promise<AssignResult> {
  const { task, to } = input;
  const get = async () => (await read<{ task?: BxTask }>('tasks.task.get', { taskId: task.taskId, select: ['ID', 'STATUS', 'RESPONSIBLE_ID', 'CREATED_BY', 'GROUP_ID'] }))?.task ?? null;
  const t = await get().catch(e => { throw new OrphanError(`Битрикс не отдал задачу: ${e instanceof Error ? e.message : e}`); });
  if (!t) return { taskId: task.taskId, ok: false, detail: 'Задача не найдена (удалена?)' };
  if (num(t.groupId) !== REPEAT_PROJECT_GROUP_ID) return { taskId: task.taskId, ok: false, detail: 'Задача уже не в проекте «Повторные продажи»' };
  if (!OPEN.includes(num(t.status))) return { taskId: task.taskId, ok: false, detail: num(t.status) === 4 ? 'Задача сдана на проверку — её принимают, а не передают' : 'Задача уже закрыта' };
  const resp = String(num(t.responsibleId));
  if (resp === to) return { taskId: task.taskId, ok: true, detail: 'Уже на этом менеджере' };
  if (resp !== task.ownerId) return { taskId: task.taskId, ok: false, detail: `Задачу уже передали (сейчас на #${resp}) — обновите список` };

  const fields: Record<string, unknown> = { RESPONSIBLE_ID: Number(to) };
  const creator = String(num(t.createdBy));
  // Постановщик тоже не работает — постановщиком ставим нажавшего: иначе сданную задачу некому принять.
  if (input.actorId && creator !== '0' && creator !== input.actorId && input.creatorOrphan(creator)) fields.CREATED_BY = Number(input.actorId);
  try {
    await writeOnce(taskWebhook(), 'tasks.task.update', { taskId: task.taskId, fields });
  } catch (e) {
    return { taskId: task.taskId, ok: false, detail: `Битрикс не принял: ${e instanceof DealCreateError || e instanceof Error ? e.message : e}` };
  }
  const after = await get().catch(() => null);
  if (after && String(num(after.responsibleId)) !== to) return { taskId: task.taskId, ok: false, detail: `Битрикс принял запись, но исполнитель — #${num(after.responsibleId)}` };

  const notes: string[] = [fields.CREATED_BY ? 'исполнитель и постановщик сменены' : 'исполнитель сменён'];
  let dealReassigned: AssignResult['dealReassigned'];
  if (task.dealId && task.dealOnOwner) {
    if (!input.reassignDeal) notes.push('сделку не трогали: смена менеджера выключена в настройках канбана');
    else {
      try {
        const workflowId = await startReassign(task.dealId, to);
        dealReassigned = { dealId: task.dealId, from: task.ownerId, to, clientKey: task.clientKey, workflowId };
        notes.push('сделка — новому менеджеру');
      } catch (e) {
        notes.push(`сделку передать не вышло: ${e instanceof Error ? e.message : e}`);
      }
    }
  }
  if (input.actorId) {
    await postToTaskChat(task.taskId, input.actorId,
      `Задача передана вам: прежний ответственный (${input.ownerName}) больше не работает. Передал ${input.actorName}.`).catch(() => false);
  }
  return { taskId: task.taskId, ok: true, detail: notes.join('; '), dealReassigned };
}

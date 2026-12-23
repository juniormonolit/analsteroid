// «Ничьи задачи» (просьба РОПа 14.12: «по отдельной кнопке выводились все задачи по тем аккаунтам, на которых сейчас
// никто не работает, чтобы оттуда раскидывать задачи на активных работающих»).
//
// Ничья = открытая задача проекта «Повторные продажи» (118: новая, ждёт, выполняется, отложена, сдана и ждёт приёмки —
// последняя с пометкой), чей ответственный не работает (orphansShared.ts: orphanReason):
//   • bitrix_off — отключён в Битриксе (живой user.get — снимок Увольнятора, кэш 10 мин);
//   • dismissed  — у Увольнятора есть прогон «done»;
//   • leaving    — не уволен, но прогон Увольнятора черновик/отменён/идёт или объявлено об увольнении: пометкой, решает РОП.
// Оргструктуру и sa.employees как признак НЕ берём: оргструктура уволенных не снимает (прод 14.12: ничьих по ней 0 из 711),
// sa.employees отстаёт в обе стороны (новых МСК нет; Генкал/Бабак работают, а is_active=false). Из оргструктуры — только отдел.
// Статус и ответственный сверяются с живым Битриксом (liveTasks): копия sa.bitrix_task_current отстаёт (14.12: задачи
// 1866, закрытые во время прогона Увольнятора, в копии висели «ждёт выполнения»).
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
import { analyticsDb, systemDb } from '@/lib/db/clients';
import { CLIENT_KEY_SQL } from '@/features/customers/engine/clientKey';
import { getCachedClientNames } from '@/lib/bitrix/clientNames';
import { userDirectory } from '@/features/dismissal/engine/users';
import type { RopScope } from '@/features/tv/engine/access';
import { REPEAT_PROJECT_GROUP_ID } from './config';
import { DealCreateError, postToTaskChat, read, startReassign, taskWebhook, writeOnce } from './createDeal';

import { isGone, orphanReason, reoccupied, type OrphanList, type OrphanOwner, type OrphanTask, type PersonSignals, type ZoneAccount } from './orphansShared';
export { orphanReason, type OrphanList, type OrphanOwner, type OrphanReason, type OrphanTask } from './orphansShared';

/** Открытые статусы: новая, ждёт, выполняется, ждёт приёмки (4 — с пометкой), отложена. */
const OPEN = [1, 2, 3, 4, 6];

interface Row {
  task_id: string; title: string | null; status: number; deadline_at: Date | null; created_at: Date | null;
  responsible_id: string; responsible_name: string | null; created_by: string | null;
  deal_id: string | null; deal_title: string | null; deal_mgr: string | null; client_key: string | null;
  org_name: string | null; org_dept_id: string | null; org_dept: string | null;
}

async function loadRows(): Promise<Row[]> {
  const r = await analyticsDb().query<Row>(
    `WITH t AS (
       SELECT t.task_id, t.title, t.status, t.deadline_at, t.created_at, t.responsible_id, t.responsible_name, t.created_by, t.deal_id
         FROM sa.bitrix_task_current t
        WHERE t.group_id = $1 AND NOT t.is_deleted AND t.status = ANY($2::int[]) AND coalesce(t.responsible_id, 0) > 0),
     o AS (
       SELECT DISTINCT ON (manager_bitrix_user_id) manager_bitrix_user_id AS id, manager_name, department_id::text AS dept_id,
              department_name
         FROM sa.org_resolved_hierarchy WHERE manager_bitrix_user_id IS NOT NULL
        ORDER BY manager_bitrix_user_id, is_active DESC)
     SELECT t.task_id::text, t.title, t.status, t.deadline_at, t.created_at, t.responsible_id::text, t.responsible_name,
            t.created_by::text, t.deal_id::text, d.deal_name AS deal_title, d.current_manager_id::text AS deal_mgr,
            CASE WHEN d.deal_id IS NOT NULL THEN (${CLIENT_KEY_SQL}) END AS client_key,
            o.manager_name AS org_name, o.dept_id AS org_dept_id, o.department_name AS org_dept
       FROM t
       LEFT JOIN sa.deals d ON d.deal_id = t.deal_id
       LEFT JOIN o ON o.id = t.responsible_id::text`,
    [REPEAT_PROJECT_GROUP_ID, OPEN],
  );
  return r.rows;
}

async function bitrixDir(): Promise<Map<string, { active: boolean; name: string }> | null> {
  const dir = await userDirectory().catch(e => { console.warn('[repeat-kanban] ничьи: пользователи Битрикса:', e instanceof Error ? e.message : e); return null; });
  return dir ? new Map(dir.map(u => [String(u.bitrixId), { active: u.active, name: u.name }])) : null;
}

/** Признаки людей: sa.employees, прогоны и объявления Увольнятора (системная БД), живой Битрикс. */
async function loadSignals(ids: string[]): Promise<(id: string) => PersonSignals> {
  const want = [...new Set(ids.filter(x => /^\d{1,10}$/.test(x)))];
  const [runs, bx] = await Promise.all([
    systemDb().query<{ id: string; done: boolean; open: boolean; done_at: Date | null }>(
      `SELECT id, bool_or(done) AS done, bool_or(open) AS open, max(done_at) AS done_at FROM (
         SELECT source_bitrix_id::text AS id, status = 'done' AS done, status <> 'done' AND status <> 'failed' AS open,
                CASE WHEN status = 'done' THEN finished_at END AS done_at
           FROM dismissal_runs WHERE source_bitrix_id::text = ANY($1::text[])
         UNION ALL
         SELECT source_bitrix_id::text, false, true, NULL::timestamptz FROM dismissal_watch_cases WHERE source_bitrix_id::text = ANY($1::text[])
       ) x GROUP BY 1`, [want],
    ).then(r => new Map(r.rows.map(x => [x.id, x]))).catch(e => { console.warn('[repeat-kanban] ничьи: Увольнятор:', e instanceof Error ? e.message : e); return new Map<string, { done: boolean; open: boolean; done_at: Date | null }>(); }),
    bitrixDir(),
  ]);
  // Уволенный аккаунт отдали новому человеку — он работает (имя сменилось на человеческое после прогона).
  const doneIds = [...runs].filter(([, x]) => x.done).map(([id]) => id);
  const taken = new Set<string>();
  if (doneIds.length) {
    const h = await analyticsDb().query<{ id: string; name: string; from: Date }>(
      `SELECT bitrix_user_id::text AS id, name, valid_from AS "from" FROM sa.employee_name_history WHERE bitrix_user_id::text = ANY($1::text[])`, [doneIds],
    ).then(r => r.rows).catch(e => { console.warn('[repeat-kanban] ничьи: история имён:', e instanceof Error ? e.message : e); return []; });
    for (const id of doneIds) if (reoccupied(runs.get(id)!.done_at, h.filter(x => x.id === id))) taken.add(id);
  }
  return (id: string) => ({
    runDone: !!runs.get(id)?.done && !taken.has(id),
    leaving: !!runs.get(id)?.open,
    // Нет в справочнике Битрикса вовсе (удалён) — тоже «отключён».
    bitrixActive: bx ? (bx.get(id)?.active ?? false) : undefined,
  });
}

/** Проверка «этот человек ушёл» (не «уходит») — для постановщиков. */
export async function notWorkingCheck(ids: string[]): Promise<(id: string) => boolean> {
  const sig = await loadSignals(ids);
  return (id: string) => isGone(orphanReason(sig(id)));
}

type Live = Map<number, { status: number; resp: string }>;
const liveCache = new Map<string, { at: number; map: Live }>();
/** Статус и ответственный задач из живого Битрикса (только чтение, по 50 ID). null — Битрикс не ответил. */
async function liveTasks(ids: number[]): Promise<Live | null> {
  if (!ids.length) return new Map();
  const key = [...ids].sort((a, b) => a - b).join(',');
  const hit = liveCache.get(key);
  if (hit && Date.now() - hit.at < 120_000) return hit.map;
  const out: Live = new Map();
  try {
    for (let i = 0; i < ids.length; i += 50) {
      const r = await read<{ tasks?: { id?: string; status?: string; responsibleId?: string }[] }>('tasks.task.list', {
        filter: { ID: ids.slice(i, i + 50) }, select: ['ID', 'STATUS', 'RESPONSIBLE_ID'], start: -1,
      });
      for (const t of r?.tasks ?? []) out.set(Number(t.id), { status: Number(t.status) || 0, resp: String(Number(t.responsibleId) || 0) });
    }
  } catch (e) {
    console.warn('[repeat-kanban] ничьи: живые задачи из Битрикса:', e instanceof Error ? e.message : e);
    return null;
  }
  if (liveCache.size > 50) liveCache.clear();
  liveCache.set(key, { at: Date.now(), map: out });
  return out;
}

function inScope(scope: RopScope, deptId: string | null, ownerId: string): boolean {
  if (scope.full) return true;
  if (scope.selfOnly) return false; // менеджер без зоны — не раскидывает
  return !!deptId && !!scope.allowedDeptIds?.has(deptId) && ownerId !== '';
}

/** Ничьи задачи в зоне и кому их можно отдать. recipients — действующие менеджеры зоны (вызывающий передаёт). */
export async function listOrphans(scope: RopScope, recipients: { id: string; name: string }[]): Promise<OrphanList> {
  const all = await loadRows();
  const sig = await loadSignals([...all.map(x => x.responsible_id), ...recipients.map(m => m.id)]);
  // Кандидаты по копии → сверка с Битриксом: закрытые, удалённые и уже переданные отбрасываем, статус — живой.
  const cand = all.filter(x => orphanReason(sig(x.responsible_id)) !== null);
  const live = await liveTasks(cand.map(x => Number(x.task_id)));
  const rows = !live ? cand : cand.flatMap(x => {
    const l = live.get(Number(x.task_id));
    return l && OPEN.includes(l.status) && l.resp === x.responsible_id ? [{ ...x, status: l.status }] : [];
  });
  const owners = new Map<string, OrphanOwner>();
  const tasks: OrphanTask[] = [];
  for (const x of rows) {
    const reason = orphanReason(sig(x.responsible_id));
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
  // Получатели — только те, кто работает и не уходит.
  const working = recipients.filter(m => orphanReason(sig(m.id)) === null);
  return {
    verified: !!live,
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
  task: OrphanTask; to: string; actorId: string | null; actorName: string; ownerName: string; reassignDeal: boolean; creatorGone: (id: string) => Promise<boolean>;
}): Promise<AssignResult> {
  const { task, to } = input;
  const get = async () => (await read<{ task?: BxTask }>('tasks.task.get', { taskId: task.taskId, select: ['ID', 'STATUS', 'RESPONSIBLE_ID', 'CREATED_BY', 'GROUP_ID'] }))?.task ?? null;
  const t = await get().catch(e => { throw new OrphanError(`Битрикс не отдал задачу: ${e instanceof Error ? e.message : e}`); });
  if (!t) return { taskId: task.taskId, ok: false, detail: 'Задача не найдена (удалена?)' };
  if (num(t.groupId) !== REPEAT_PROJECT_GROUP_ID) return { taskId: task.taskId, ok: false, detail: 'Задача уже не в проекте «Повторные продажи»' };
  if (!OPEN.includes(num(t.status))) return { taskId: task.taskId, ok: false, detail: 'Задача уже закрыта' };
  const resp = String(num(t.responsibleId));
  if (resp === to) return { taskId: task.taskId, ok: true, detail: 'Уже на этом менеджере' };
  if (resp !== task.ownerId) return { taskId: task.taskId, ok: false, detail: `Задачу уже передали (сейчас на #${resp}) — обновите список` };

  const fields: Record<string, unknown> = { RESPONSIBLE_ID: Number(to) };
  const creator = String(num(t.createdBy));
  // Постановщик тоже не работает — постановщиком ставим нажавшего: иначе сданную задачу некому принять.
  if (input.actorId && creator !== '0' && creator !== input.actorId && await input.creatorGone(creator).catch(() => false)) fields.CREATED_BY = Number(input.actorId);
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

/**
 * Аккаунты зоны для пикера менеджеров доски и кнопки «Ничьи задачи» (отзыв РОПа 14.12: «по кнопке выбирал сразу все
 * ничейные аккаунты и выдавал вот так в виде доски»). Берёт список менеджеров доски (оргструктура — уволенных не снимает,
 * поэтому они там есть) и добавляет ответственных открытых задач повторки из зоны, которых в списке нет. Каждому — off
 * (почему не работает); пустое имя (живой случай: «менеджер без имени» в фильтре) — из справочника Битрикса.
 */
export async function zoneAccounts(scope: RopScope, managers: { id: string; name: string }[]): Promise<ZoneAccount[]> {
  const rows = await loadRows().catch(e => { console.warn('[repeat-kanban] ничьи: задачи:', e instanceof Error ? e.message : e); return [] as Row[]; });
  const listed = new Set(managers.map(m => m.id));
  const extra = new Map<string, string>();
  for (const x of rows) {
    if (listed.has(x.responsible_id) || extra.has(x.responsible_id) || !inScope(scope, x.org_dept_id, x.responsible_id)) continue;
    extra.set(x.responsible_id, x.org_name || x.responsible_name || '');
  }
  const ids = [...listed, ...extra.keys()];
  const [sig, dir] = await Promise.all([loadSignals(ids), bitrixDir()]);
  const nameOf = (id: string, n: string) => n.trim() || dir?.get(id)?.name || `Сотрудник #${id}`;
  const out: ZoneAccount[] = managers.map(m => {
    const off = orphanReason(sig(m.id));
    return { id: m.id, name: nameOf(m.id, m.name), ...(off ? { off } : {}) };
  });
  for (const [id, n] of extra) {
    const off = orphanReason(sig(id));
    if (off) out.push({ id, name: nameOf(id, n), off }); // работающий вне списка — не наш (другой отдел/офис)
  }
  return out;
}

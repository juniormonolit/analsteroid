// «Мои задачи» — сборка ответов API: «Фокус», «Все», «Отдел», карточка. Доступ: право section.my_tasks (роут),
// чужие задачи — только в зоне руководителя (focus.ts: canViewPerson / canViewTask, решение владельца №9).
import { analyticsDb, systemDb } from '@/lib/db/clients';
import type { SessionScope } from '@/lib/org/sessionScope';
import { fetchBigTask } from '@/features/big-deals-kanban/engine/actions';
import { fetchChat, type BxTaskFull } from '@/features/big-deals-kanban/engine/taskDetails';
import { fillFileNames } from '@/features/big-deals-kanban/engine/files';
import { taskUrl, dealUrl } from '@/features/big-deals-kanban/engine/config';
import { read } from '@/features/repeat-kanban/engine/createDeal';
import {
  buildFocus, canViewPerson, canViewTask, deptCounts, isOpenStatus, lightOf, overdueDays, rankCompare, rolesOf,
} from './focus';
import { closedDaily, closedSince, deadlineLog, loadTask, loadTasksFor, movesByExecutor30d, namesOf, syncInfo } from './repo';
import { buildBoard, doneTiles, mskDayStart, mskWeekStart, mskYmd } from './board';
import { busyIntervals } from '@/features/tasker/engine/availability';
import type {
  AllFilters, AllResponse, BoardResponse, DayResponse, DeptResponse, DeptRow, FocusPerson, FocusResponse, MyTask, MyTaskCardView, SyncInfo,
} from './types';

export class MyTasksError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

const COPY_NOTE = 'Полная синхронизация задач ещё не включена — показаны задачи из общей копии Битрикса: только где вы исполнитель '
  + 'или постановщик (соисполнители и наблюдатели появятся после включения).';

async function personOf(id: string): Promise<FocusPerson> {
  const r = await analyticsDb().query<{ name: string | null; dept: string | null }>(
    `SELECT manager_name AS name, department_name AS dept FROM sa.org_resolved_hierarchy
      WHERE manager_bitrix_user_id = $1::int ORDER BY is_active DESC LIMIT 1`, [Number(id)]).catch(() => ({ rows: [] as { name: string | null; dept: string | null }[] }));
  return { id, name: r.rows[0]?.name?.trim() || `Сотрудник ${id}`, deptName: r.rows[0]?.dept ?? null };
}

function resolvePerson(scope: SessionScope, viewer: string | null, requested: string | null | undefined): { id: string; readOnly: boolean } {
  const id = (requested ?? '').trim() || viewer;
  if (!id || !/^\d+$/.test(id)) throw new MyTasksError(viewer ? 'Некорректный сотрудник' : 'К вашему аккаунту не привязан сотрудник Битрикса — задач не найти', 400);
  if (!canViewPerson(scope, viewer, id)) throw new MyTasksError('Этот сотрудник не в вашей зоне', 403);
  return { id, readOnly: id !== viewer };
}

export async function focusView(scope: SessionScope, viewer: string | null, requested: string | null, now = Date.now()): Promise<FocusResponse> {
  const { id, readOnly } = resolvePerson(scope, viewer, requested);
  const sync = await syncInfo();
  const [person, { tasks }] = await Promise.all([personOf(id), loadTasksFor([id], { own: sync.ready })]);
  const sections = buildFocus(tasks, id, now);
  const count = (k: string) => sections.find(s => s.key === k)?.items.length ?? 0;
  const notes: string[] = [];
  if (!sync.ready) notes.push(COPY_NOTE);
  return {
    person, readOnly, sections, sync: pub(sync), notes,
    counts: { burning: count('burning'), today: count('today'), waiting: count('waiting'), delegated: count('delegated'), helping: count('helping'), later: count('later'), backlog: count('backlog') },
  };
}

/** Доска и «День» (итерация 1 концепции 2.0): все задачи человека, разложенные по колонкам, и плитки «сделано». */
export async function boardView(scope: SessionScope, viewer: string | null, requested: string | null, now = Date.now()): Promise<BoardResponse> {
  const { id, readOnly } = resolvePerson(scope, viewer, requested);
  const sync = await syncInfo();
  const [person, { tasks, truncated }, daily] = await Promise.all([
    personOf(id), loadTasksFor([id], { own: sync.ready }), closedDaily(id, sync.ready),
  ]);
  const notes: string[] = [];
  if (!sync.ready) notes.push(COPY_NOTE);
  if (truncated) notes.push('Задач больше 2000 — показаны открытые и самые свежие закрытые.');
  return { person, readOnly, items: buildBoard(tasks, id, now), tiles: doneTiles(daily, now), truncated, sync: pub(sync), notes };
}

/** Встречи недели человека для «Дня»: календарь Битрикса (на чтение) + собрания, сессии, обучения, слоты Задачника. */
export async function dayView(scope: SessionScope, viewer: string | null, requested: string | null, week: string | null, now = Date.now()): Promise<DayResponse> {
  const { id } = resolvePerson(scope, viewer, requested);
  const base = week && /^\d{4}-\d{2}-\d{2}$/.test(week) ? Date.parse(`${week}T12:00:00+03:00`) : now;
  const from = mskWeekStart(Number.isFinite(base) ? base : now);
  const { people, bitrixChecked } = await busyIntervals([id], from, from + 7 * 86_400_000, () => true);
  return { weekStart: mskYmd(from), busy: people[0]?.busy ?? [], bitrixChecked };
}

const pub = (s: SyncInfo): SyncInfo => ({ source: s.source, syncedAt: s.syncedAt, stale: s.stale });

export async function allView(scope: SessionScope, viewer: string | null, requested: string | null, f: AllFilters, now = Date.now()): Promise<AllResponse> {
  const { id, readOnly } = resolvePerson(scope, viewer, requested);
  const sync = await syncInfo();
  const withClosed = f.state === 'closed' || f.state === 'all';
  const [person, { tasks, truncated }] = await Promise.all([personOf(id), loadTasksFor([id], { own: sync.ready, withClosed, q: f.q })]);
  const groups = new Map<number, string>();
  for (const t of tasks) if (t.groupId) groups.set(t.groupId, t.groupName ?? `Проект ${t.groupId}`);
  const rows = tasks
    .map(t => ({ task: t, roles: rolesOf(t, id), overdueDays: isOpenStatus(t.status) && t.status !== 4 ? overdueDays(t, now) : 0 }))
    .filter(r => r.roles.length)
    .filter(r => !f.roles?.length || r.roles.some(x => f.roles!.includes(x)))
    .filter(r => !f.groupIds?.length || (r.task.groupId != null && f.groupIds.includes(r.task.groupId)))
    .filter(r => {
      const st = r.task.status;
      switch (f.state ?? 'open') {
        case 'open': return isOpenStatus(st);
        case 'waiting': return st === 4;
        case 'closed': return st === 5 || st === 7;
        default: return true;
      }
    })
    .filter(r => !f.overdueOnly || r.overdueDays > 0)
    .sort((a, b) => {
      const oa = isOpenStatus(a.task.status) ? 0 : 1, ob = isOpenStatus(b.task.status) ? 0 : 1;
      if (oa !== ob) return oa - ob;
      if (oa === 1) return String(b.task.closedAt ?? '').localeCompare(String(a.task.closedAt ?? ''));
      return rankCompare(a.task, b.task, now);
    });
  return {
    person, readOnly, rows, truncated, sync: pub(sync),
    groups: [...groups].map(([gid, name]) => ({ id: gid, name })).sort((a, b) => a.name.localeCompare(b.name, 'ru')),
  };
}

/** «Отдел»: люди зоны руководителя со светофором. Состав — оргструктура (действующие), кроме самого смотрящего. */
export async function deptView(scope: SessionScope, viewer: string | null, now = Date.now()): Promise<DeptResponse> {
  if (scope.kind === 'self' && ![...scope.managerIds].some(x => x !== viewer)) throw new MyTasksError('«Отдел» — для руководителей', 403);
  const org = await analyticsDb().query<{ id: string; name: string | null; dept: string | null }>(
    `SELECT DISTINCT ON (manager_bitrix_user_id) manager_bitrix_user_id::text AS id, manager_name AS name, department_name AS dept
       FROM sa.org_resolved_hierarchy WHERE is_active ORDER BY manager_bitrix_user_id`);
  const people = org.rows.filter(p => p.id !== viewer && (scope.kind === 'all' || scope.managerIds.has(p.id)));
  const ids = people.map(p => p.id);
  const sync = await syncInfo();
  const tasks = ids.length ? await openTasksOf(ids, sync.ready) : [];
  const [moves, closedWeek] = await Promise.all([
    movesByExecutor30d(ids), closedSince(ids, new Date(mskWeekStart(now)), sync.ready),
  ]);
  const dayEnd = mskDayStart(now) + 86_400_000;
  const byPerson = new Map<string, MyTask[]>(ids.map(x => [x, []]));
  for (const t of tasks) {
    const touched = new Set([t.responsibleId, t.creatorId, ...t.accomplices].filter((x): x is string => !!x));
    for (const p of touched) byPerson.get(p)?.push(t);
  }
  const rows: DeptRow[] = people.map(p => {
    const mine = byPerson.get(p.id) ?? [];
    const c = deptCounts(mine, p.id, now);
    const todayTasks = mine.filter(t => t.responsibleId === p.id && t.status !== 4 && t.deadline && Date.parse(t.deadline) < dayEnd
      && now - Date.parse(t.deadline) <= 30 * 86_400_000).length;
    return { id: p.id, name: p.name?.trim() || `#${p.id}`, deptName: p.dept, ...c, movesByExecutor30d: moves.get(p.id) ?? 0, light: lightOf(c),
      todayTasks, closedWeek: closedWeek.get(p.id) ?? 0 };
  }).filter(r => r.open || r.waitingControl || r.toAccept || r.backlog || r.closedWeek)
    .sort((a, b) => order(a.light) - order(b.light) || b.burning - a.burning || b.oldestBurningDays - a.oldestBurningDays || a.name.localeCompare(b.name, 'ru'));
  const notes = ['«Тонет» (красный) — 10 и больше горящих задач или самая старая просрочка 3 дня и больше. Завалы (просрочено больше 30 дней) на цвет не влияют — амнистия.'];
  if (!sync.ready) notes.push(COPY_NOTE);
  return { rows, sync: pub(sync), notes };
}

const order = (l: DeptRow['light']) => (l === 'red' ? 0 : l === 'yellow' ? 1 : 2);

/** Открытые задачи людей (без лимита строк — для подсчётов «Отдела»). */
async function openTasksOf(ids: string[], own: boolean): Promise<MyTask[]> {
  const people = ids.map(Number);
  const sql = own
    ? `SELECT task_id, status, responsible_id, created_by, accomplices, deadline_at, greatest(changed_at, last_comment_at) AS changed_at FROM public.my_tasks_bx
        WHERE NOT is_deleted AND status IN (1, 2, 3, 4)
          AND (responsible_id = ANY($1::int[]) OR created_by = ANY($1::int[]) OR accomplices && $1::int[])`
    : `SELECT task_id, status, responsible_id, created_by, NULL::int[] AS accomplices, deadline_at, changed_at FROM sa.bitrix_task_current
        WHERE NOT is_deleted AND status IN (1, 2, 3, 4) AND (responsible_id = ANY($1::int[]) OR created_by = ANY($1::int[]))`;
  const r = await (own ? systemDb() : analyticsDb()).query<{ task_id: string; status: number; responsible_id: number | null; created_by: number | null; accomplices: number[] | null; deadline_at: Date | null; changed_at: Date | null }>(sql, [people]);
  return r.rows.map(x => ({
    id: Number(x.task_id), title: '', status: Number(x.status), groupId: null, groupName: null,
    responsibleId: x.responsible_id ? String(x.responsible_id) : null, responsibleName: null,
    creatorId: x.created_by ? String(x.created_by) : null, creatorName: null,
    accomplices: (x.accomplices ?? []).map(String), auditors: [],
    deadline: x.deadline_at ? new Date(x.deadline_at).toISOString() : null, createdAt: null,
    changedAt: x.changed_at ? new Date(x.changed_at).toISOString() : null, closedAt: null,
    priority: 1, dealId: null, dealAmount: null, deadlineMoves: 0, deadlineMovesByExecutor: 0,
  }));
}

/** Карточка задачи: метаданные из синка, описание/чек-лист/чат — живьём из Битрикса (только чтение). */
export async function cardView(scope: SessionScope, viewer: string | null, taskId: number): Promise<MyTaskCardView> {
  if (!Number.isInteger(taskId) || taskId <= 0) throw new MyTasksError('Некорректная задача', 400);
  const sync = await syncInfo();
  const t = await loadTask(taskId, sync.ready);
  if (!t) throw new MyTasksError('Задача не найдена (возможно, удалена или ещё не синхронизирована)', 404);
  if (!canViewTask(scope, viewer, t)) throw new MyTasksError('Задача не в вашей зоне', 403);

  let descriptionBb: string | null = null;
  let chat: MyTaskCardView['chat'] = null;
  let checklist: MyTaskCardView['checklist'] = null;
  let bitrixError: string | null = null;
  let accomplices = t.accomplices, auditors = t.auditors;
  try {
    const bx = await fetchBigTask<BxTaskFull & { accomplices?: unknown; auditors?: unknown }>(taskId, ['DESCRIPTION', 'CHAT_ID']);
    if (bx) {
      descriptionBb = String(bx.description ?? '').slice(0, 12000);
      // Участники — живые: в копии (откат до миграции) их нет вовсе.
      const ids = (v: unknown) => (Array.isArray(v) ? v.map(String).filter(x => /^\d+$/.test(x) && x !== '0') : []);
      if (ids(bx.accomplices).length || ids(bx.auditors).length) { accomplices = ids(bx.accomplices); auditors = ids(bx.auditors); }
      const [c, cl] = await Promise.all([
        bx.chatId ? fetchChat(Number(bx.chatId)).catch(() => null) : Promise.resolve(null),
        read<unknown>('task.checklistitem.getlist', { TASKID: taskId }).catch(() => null),
      ]);
      chat = c;
      await fillFileNames(chat, viewer).catch(() => {});
      if (Array.isArray(cl)) {
        checklist = (cl as { TITLE?: unknown; IS_COMPLETE?: unknown; PARENT_ID?: unknown }[])
          .filter(x => String(x.PARENT_ID ?? '0') !== '0') // корневой элемент — заголовок списка, не пункт
          .map(x => ({ title: String(x.TITLE ?? '').slice(0, 500), done: x.IS_COMPLETE === 'Y' || x.IS_COMPLETE === true }));
      }
    } else bitrixError = 'Битрикс не нашёл задачу — показано то, что есть в синхронизации';
  } catch {
    // Текст ошибки REST целиком не логируем — в описании бывают ПДн клиентов.
    console.error('[my-tasks card] bitrix read failed', taskId);
    bitrixError = 'Битрикс сейчас не отдал описание и чат задачи';
  }
  const names = await namesOf([...accomplices, ...auditors]);
  return {
    id: t.id, title: t.title, status: t.status, groupName: t.groupName,
    responsibleName: t.responsibleName, creatorName: t.creatorName,
    accompliceNames: accomplices.map(x => names.get(x) ?? `#${x}`), auditorNames: auditors.map(x => names.get(x) ?? `#${x}`),
    deadline: t.deadline, createdAt: t.createdAt, closedAt: t.closedAt, dealId: t.dealId,
    url: taskUrl(t.id), dealUrl: t.dealId ? dealUrl(t.dealId) : null,
    descriptionBb, checklist, chat, deadlineLog: await deadlineLog(t.id),
    deadlineMoves: t.deadlineMoves, deadlineMovesByExecutor: t.deadlineMovesByExecutor, me: viewer, bitrixError,
  };
}

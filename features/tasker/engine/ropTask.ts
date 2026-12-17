// «Задача РОПу» (отзыв руководителей 17.12, features/tasker/ropTask.ts — чистая часть).
// kind='rop': исполнитель — выбранный РОП (он же «человек задачи»: manager_bitrix_id = rop_bitrix_id = executor_bitrix_id,
// поэтому задача во вкладке «РОПы» и в фильтре «РОП»), менеджеров нет; без замера, вердикта, длительности и слотов.
// TASK_CONTROL=Y — РОП сдаёт с «Что сделано», принимает постановщик (как остальные задачи Задачника с контролем).
// «Что сделать» — первым сообщением в чат задачи. Показатель по желанию: цифры отдела РОПа за период — в описание
// и в snapshot (value = «Итого» отдела на момент постановки).
// Права: только «широкий постановщик» (canOverrideLimits: админ / роль «Директор» / директор из настроек) с правом
// «ставить задачи» — те же, кто и сейчас выбирает РОПов постановщиком/исполнителем; не расширяем.
// «Задача по товару» (встреча 17.12): тот же kind='rop' с темой товарной группы и выбором «Кому» — РОП / логист (вкладка
// «Логистика» по оргструктуре логистов) / директор по продажам (вкладка «РОПы»); цифры — из строки отчёта. Права те же.
// В боевой Битрикс пишет только очередь tasker_bx_outbox.
import type { SessionUser } from '@/lib/auth/session';
import { hasPerm } from '@/lib/auth/perms';
import { analyticsDb, systemDb } from '@/lib/db/clients';
import type { SessionScope } from '@/lib/org/sessionScope';
import { getEmployeeDirectory } from '@/lib/org/employeeDirectory';
import { listPickableLogists } from '@/features/logist-kanban/engine/org/pick';
import { TASKER_PRODUCT_TASK_TOPIC_ID, TASKER_ROP_TOPIC_ID, type Snapshot } from '../types';
import {
  parseRopTask, ROP_TASK_MARKER_PREFIX, ropDeadlineIso, RopTaskInputError, ropTaskDescription, ropTaskTitle,
  ROP_RECIPIENT_LABELS, type RopDeptFigures, type RopTaskOption, type RopTaskOptionsResponse, type RopTaskRequest, type RopTaskResponse,
} from '../ropTask';
import { appBaseUrl, bxDate, fmtValue, loadMetricDefs, loadSettings, NOT_CONFIGURED_MESSAGE, TaskerError, type TaskerMetricDef, type TaskerSettings } from './config';
import { canOverrideLimits } from './create';
import { computeSnapshots, snapshotCacheScope } from './snapshot';
import { inRequestRunner, type ReportRunner } from './reportRunner';
import { drainTask, type BxOp } from './bitrix';
import { todoMessage, todoTag } from './dealTasks';
import { invalidateLive } from './live';
import { markCreated } from './deadlines';
import { resolveTopic } from './topics';

const EMPTY_SNAPSHOT: Snapshot = { value: null, deptAvg: null, ownAvg6m: null, deptName: null, enoughData: false };

export function canAssignRops(session: SessionUser, settings: TaskerSettings): boolean {
  return hasPerm(session, 'action.tasker.assign') && canOverrideLimits(session, settings);
}

interface OrgRow { rop: string | null; director: string | null; dept: string | null; manager: string }

/** Строки оргструктуры в срезе постановщика (scope 'all' — вся компания, иначе — отделы его менеджеров). */
async function orgRows(scope: SessionScope): Promise<OrgRow[]> {
  const r = await analyticsDb().query<OrgRow>(
    `SELECT DISTINCT rop_bitrix_user_id::text AS rop, department_director_bitrix_user_id::text AS director,
            department_name AS dept, manager_bitrix_user_id::text AS manager
       FROM sa.org_resolved_hierarchy
      WHERE is_active ${scope.kind === 'all' ? '' : 'AND manager_bitrix_user_id = ANY($1::text[])'}`,
    scope.kind === 'all' ? [] : [[...scope.managerIds]]);
  return r.rows;
}

/** Логисты для «Задачи по товару»: оргструктура логистов, руководители логистики первыми (как форма «Задача
 *  руководителю логистики»). Сбой — пусто (РОПу поставить всё равно можно). */
async function logistOptions(self: string | null): Promise<RopTaskOption[]> {
  const hint = { head: 'руководитель логистики', lead: 'руководитель логистов', logist: 'логист' } as const;
  return (await listPickableLogists(null, 'heads').catch(e => { console.warn('[tasker] задача по товару: логисты:', e instanceof Error ? e.message : e); return []; }))
    .filter(l => l.bitrixId !== self)
    .map(l => ({ id: l.bitrixId, name: l.name, hint: hint[l.role], role: 'logist' as const, mine: false }));
}

/** Директора по продажам: роль «Директор» (с привязкой к Битриксу) и директора из настроек Задачника — те же, кого
 *  canOverrideLimits считает директорами. Сбой — пусто. */
async function salesDirectorOptions(settings: TaskerSettings, self: string | null): Promise<RopTaskOption[]> {
  const [users, dir] = await Promise.all([
    systemDb().query<{ bx: string; name: string | null }>(
      `SELECT u.bitrix_user_id::text AS bx, u.display_name AS name FROM users u JOIN roles r ON r.id = u.role_id
        WHERE r.name = 'Директор' AND u.is_active AND u.bitrix_user_id IS NOT NULL`)
      .catch(e => { console.warn('[tasker] задача по товару: директора:', e instanceof Error ? e.message : e); return { rows: [] as { bx: string; name: string | null }[] }; }),
    getEmployeeDirectory(),
  ]);
  const acc = new Map<string, string | null>();
  for (const u of users.rows) acc.set(u.bx, u.name);
  for (const id of Object.values(settings.directors)) if (/^\d+$/.test(id) && !acc.has(id)) acc.set(id, null);
  const out: RopTaskOption[] = [];
  for (const [id, name] of acc) {
    if (id === self || dir.get(Number(id))?.isActive === false) continue;
    out.push({ id, name: dir.get(Number(id))?.name ?? name ?? `#${id}`, hint: 'Директор по продажам', role: 'sales_director', mine: false });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}

/** Кому можно поставить: РОПы и директора отделов среза; РОПы отделов, где нажавший — директор, первыми.
 *  Для «Задачи по товару» — ещё логисты и директора по продажам. */
export async function ropTaskOptions(session: SessionUser, scope: SessionScope): Promise<RopTaskOptionsResponse> {
  const settings = await loadSettings();
  if (!canAssignRops(session, settings)) return { allowed: false, options: [] };
  const selfId = session.bitrixUserId ? String(session.bitrixUserId) : null;
  const [rows, dir, logists, salesDirectors] = await Promise.all([orgRows(scope), getEmployeeDirectory(), logistOptions(selfId), salesDirectorOptions(settings, selfId)]);
  const self = session.bitrixUserId ? String(session.bitrixUserId) : null;
  const acc = new Map<string, { role: 'rop' | 'director'; depts: Set<string>; mine: boolean }>();
  const add = (id: string | null, role: 'rop' | 'director', dept: string | null, mine: boolean) => {
    if (!id || !/^\d+$/.test(id) || id === self || dir.get(Number(id))?.isActive === false) return;
    const cur = acc.get(id) ?? { role, depts: new Set<string>(), mine: false };
    if (role === 'rop') cur.role = 'rop';
    if (dept) cur.depts.add(dept);
    cur.mine ||= mine;
    acc.set(id, cur);
  };
  for (const x of rows) {
    const mine = !!self && x.director === self;
    add(x.rop, 'rop', x.dept, mine);
    add(x.director, 'director', x.dept, false);
  }
  const options: RopTaskOption[] = [...acc.entries()].map(([id, v]) => ({
    id, name: dir.get(Number(id))?.name ?? `#${id}`, role: v.role, mine: v.mine,
    hint: [v.role === 'director' ? 'Директор отдела' : null, [...v.depts].sort().join(', ') || null].filter(Boolean).join(' · ') || null,
  }));
  options.sort((a, b) => Number(b.mine) - Number(a.mine) || Number(a.role === 'director') - Number(b.role === 'director') || a.name.localeCompare(b.name, 'ru'));
  return { allowed: true, options, logists, salesDirectors };
}

const fmtYmd = (s: string) => s.split('-').reverse().join('.');

/** Цифры отдела РОПа за период: «Итого» отдела(ов) + менеджеры (худшие первыми). Сбой — null (задачу не валим). */
async function deptFigures(
  run: ReportRunner, session: SessionUser, scope: SessionScope, ropId: string, metric: TaskerMetricDef, period: { from: string; to: string },
): Promise<{ figures: RopDeptFigures; snapshot: Snapshot } | null> {
  try {
    const managers = [...new Set((await orgRows(scope)).filter(x => x.rop === ropId).map(x => x.manager))];
    if (!managers.length) return null;
    const snaps = await computeSnapshots(run, managers, metric, period, { withOwnAvg: false, cacheScope: snapshotCacheScope(scope.kind, session.id) });
    const dir = await getEmployeeDirectory();
    const depts = new Map<string, number | null>();
    for (const s of Object.values(snaps)) if (s.deptName && !depts.has(s.deptName)) depts.set(s.deptName, s.deptAvg);
    const ms = managers.map(id => ({ id, v: snaps[id]?.value ?? null })).filter(x => x.v != null) as { id: string; v: number }[];
    ms.sort((a, b) => (metric.higherIsBetter ? a.v - b.v : b.v - a.v));
    const [firstDept, firstVal] = [...depts.entries()][0] ?? [null, null];
    return {
      figures: {
        metricLabel: metric.label, periodLabel: `${fmtYmd(period.from)} — ${fmtYmd(period.to)}`,
        depts: [...depts.entries()].map(([name, v]) => ({ name, value: fmtValue(v, metric.format) })),
        managers: ms.map(x => ({ name: dir.get(Number(x.id))?.name ?? `#${x.id}`, value: fmtValue(x.v, metric.format) })),
      },
      snapshot: { value: firstVal, deptAvg: firstVal, ownAvg6m: null, deptName: firstDept, enoughData: firstVal != null },
    };
  } catch (e) {
    console.warn('[tasker] цифры отдела для задачи РОПу:', e instanceof Error ? e.message : e);
    return null;
  }
}

export async function createRopTask(
  session: SessionUser, scope: SessionScope, raw: unknown, run: ReportRunner = inRequestRunner,
): Promise<RopTaskResponse> {
  let r: RopTaskRequest;
  try { r = parseRopTask(raw); } catch (e) {
    if (e instanceof RopTaskInputError) throw new TaskerError(e.message);
    throw e;
  }
  const settings = await loadSettings();
  if (!canAssignRops(session, settings)) throw new TaskerError('Ставить задачи РОПам могут директора и администраторы', 'forbidden', 403);
  const creatorBx = session.bitrixUserId ? String(session.bitrixUserId) : null;
  if (!creatorBx) throw new TaskerError('Аккаунт не привязан к сотруднику Битрикса — постановщика нет', 'forbidden', 403);

  const marker = `${ROP_TASK_MARKER_PREFIX}-${r.clientKey.replace(/[^\w]/g, '').slice(0, 24)}`;
  const dupe = async (): Promise<RopTaskResponse | null> => {
    const x = (await systemDb().query<{ id: string; bitrix_task_id: string | null; executor_name: string | null }>(
      `SELECT id, bitrix_task_id, executor_name FROM tasker_tasks WHERE marker = $1`, [marker])).rows[0];
    return x ? { taskerTaskId: Number(x.id), bitrixTaskId: x.bitrix_task_id ? Number(x.bitrix_task_id) : null, duplicate: true, ropName: x.executor_name ?? '', warning: null } : null;
  };
  const existing = await dupe();
  if (existing) return existing;

  const opts = await ropTaskOptions(session, scope);
  const pool = r.recipient === 'logist' ? opts.logists ?? [] : r.recipient === 'director' ? opts.salesDirectors ?? [] : opts.options;
  const rop = pool.find(o => o.id === r.ropBitrixId);
  if (!rop) throw new TaskerError(`Этого сотрудника нет в списке «${ROP_RECIPIENT_LABELS[r.recipient]}» — выберите из списка`);
  if (!settings.groupId) throw new TaskerError(NOT_CONFIGURED_MESSAGE, 'not_configured', 409);
  const defs = await loadMetricDefs();
  // Товарная группа без темы (pg_<id>_amount из отчёта) заводится сама — как у «Теории» (topics.ts).
  const metric: TaskerMetricDef | null = r.metricId ? await resolveTopic(r.metricId, { ensureBy: session.login }) : null;
  const product = metric?.kind === 'product_group';
  if (r.recipient !== 'rop' && !product) throw new TaskerError('Логисту и директору по продажам — только «Задача по товару»: выберите товарную группу');
  const topic = (product ? defs.find(m => m.id === TASKER_PRODUCT_TASK_TOPIC_ID) : null) ?? defs.find(m => m.id === TASKER_ROP_TOPIC_ID);
  if (!topic) throw new TaskerError('«Задача РОПу» ещё не включена: не накачена миграция 331', 'not_configured', 409);
  const deadlineIso = ropDeadlineIso(r.deadline);
  // Цифры: из строки отчёта, откуда открыли; иначе (только РОПу) — по отделу РОПа за период.
  const fig = metric && r.period && r.recipient === 'rop' && !r.reportFigures ? await deptFigures(run, session, scope, rop.id, metric, r.period) : null;

  const today = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Moscow' }).slice(0, 10);
  const controlDate = new Date(deadlineIso).toLocaleString('sv-SE', { timeZone: 'Europe/Moscow' }).slice(0, 10);
  const title = ropTaskTitle(r.body, metric?.label ?? null, product ? 'Задача по товару' : 'Задача РОПу');
  const ins = await systemDb().query<{ id: string }>(
    `INSERT INTO tasker_tasks (marker, manager_bitrix_id, manager_name, rop_bitrix_id, rop_name, director_bitrix_id, director_name,
        creator_bitrix_id, creator_user_id, creator_name, dept_name, metric_id, period_from, period_to, snapshot, target, template_id,
        title, body, deadline, duration_min, control_date, kind, executor_bitrix_id, executor_name, auditor_ids)
     VALUES ($1,$2,$3,$2,$3,NULL,NULL,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,NULL,$12,$13,$14,$15,30,$16,'rop',$2,$3,'{}'::text[])
     ON CONFLICT (marker) DO NOTHING
     RETURNING id`,
    [marker, rop.id, rop.name, creatorBx, session.id, session.displayName, fig?.snapshot.deptName ?? null,
      (metric ?? topic).id, r.period?.from ?? today, r.period?.to ?? today, JSON.stringify(fig?.snapshot ?? EMPTY_SNAPSHOT),
      r.templateId, title, r.body, deadlineIso, controlDate]);
  if (!ins.rows[0]) return (await dupe())!; // гонка двух нажатий: вторая вставка уступила первой
  const taskId = Number(ins.rows[0].id);
  await markCreated(taskId, { control: true, deadline: deadlineIso });

  const fields: Record<string, unknown> = {
    TITLE: title,
    DESCRIPTION: ropTaskDescription({ body: r.body, figures: fig?.figures ?? null, report: r.reportFigures, taskerUrl: `${appBaseUrl()}/tasker?task=${taskId}`, marker, creatorName: session.displayName }),
    RESPONSIBLE_ID: Number(rop.id),
    CREATED_BY: Number(creatorBx),
    TAGS: [topic.tag, ...(metric ? [metric.tag] : [])],
    DEADLINE: bxDate(deadlineIso),
    TASK_CONTROL: 'Y',
  };
  const ops: BxOp[] = [
    { op: 'create_task', fields, marker, creatorBitrixId: creatorBx },
    { op: 'comment', text: todoMessage(r.body, deadlineIso, marker), authorBitrixId: creatorBx, dedupeTag: todoTag(marker) },
  ];
  const values: string[] = [];
  const params: unknown[] = [taskId];
  ops.forEach((op, i) => { values.push(`($1, $${2 * i + 2}, $${2 * i + 3}::jsonb)`); params.push(op.op, JSON.stringify(op)); });
  await systemDb().query(`INSERT INTO tasker_bx_outbox (task_id, op, payload) VALUES ${values.join(', ')}`, params);
  const res = await drainTask(taskId, { force: true }).catch(e => ({ done: 0, error: e instanceof Error ? e.message : String(e) }));
  invalidateLive(settings.groupId);
  const bx = await systemDb().query<{ bitrix_task_id: string | null }>(`SELECT bitrix_task_id FROM tasker_tasks WHERE id = $1`, [taskId]);
  return {
    taskerTaskId: taskId, bitrixTaskId: bx.rows[0]?.bitrix_task_id ? Number(bx.rows[0].bitrix_task_id) : null, duplicate: false, ropName: rop.name,
    warning: res.error ? `Задача сохранена в Задачнике, но Битрикс пока не принял (${res.error}) — повторим автоматически` : null,
  };
}

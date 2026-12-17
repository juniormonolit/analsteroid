// «Задача руководителю логистики» (собрание 17.12): задача логисту по сделке в Задачник из окна задачи БЧ / повторки.
// Как задачи по сделке (dealTasks.ts): kind='deal', UF_CRM_TASK = D_<сделка>, TASK_CONTROL=Y (принимает постановщик),
// ALLOW_CHANGE_DEADLINE=N, «что сделать» — первым сообщением в чат. Отличия:
//   • исполнитель — выбранный логист (оргструктура логистики, тот же список, что у формы), не менеджер сделки;
//   • постановщик — нажавший; соисполнителя-РОПа и наблюдателя-директора нет;
//   • лимита «одна открытая по сделке» нет: логисту по сделке можно ставить несколько задач (разные логисты/вопросы);
//     от двойного нажатия — маркер из ключа формы (TSK-lgs-<ключ>, UNIQUE marker → ON CONFLICT);
//   • автопроверки движения сделки к сроку нет (checkDealsDue пропускает TSK-lgs…): итог — ответ логиста.
// Права: тот же доступ, что у окна, из которого ставят (БЧ — visibility.canSeeTask, повторка — repeatTaskForViewer),
// и сделка задачи должна совпадать с dealId запроса. В боевой Битрикс пишет только очередь tasker_bx_outbox.
import type { SessionUser } from '@/lib/auth/session';
import { systemDb } from '@/lib/db/clients';
import { hasPerm } from '@/lib/auth/perms';
import { TASKER_DEAL_TOPIC_ID } from '../types';
import {
  LOGIST_TASK_MARKER_PREFIX, LogistTaskInputError, logistChatBody, logistTaskDescription, logistTaskTitle, logistTodo, parseLogistTask,
  type LogistTaskRequest, type LogistTaskResponse,
} from '../logistTask';
import { appBaseUrl, bxDate, loadMetricDefs, loadSettings, mskToday, NOT_CONFIGURED_MESSAGE, portalBaseUrl, TaskerError, toMskIso } from './config';
import { drainTask, type BxOp } from './bitrix';
import { dealUrl, loadDealSnapshots, todoMessage, todoTag } from './dealTasks';
import { invalidateLive } from './live';
import { markCreated } from './deadlines';

const EMPTY_SNAPSHOT = { value: null, deptAvg: null, ownAvg6m: null, deptName: null, enoughData: false };

/** Видит ли нажавший задачу, из окна которой ставит, и та ли у неё сделка. */
async function assertSource(session: SessionUser, r: LogistTaskRequest): Promise<void> {
  if (r.board === 'repeat') {
    const { repeatTaskForViewer } = await import('@/features/repeat-kanban/engine/taskWindow');
    const a = await repeatTaskForViewer(session, r.sourceTaskId).catch(e => { throw new TaskerError(e instanceof Error ? e.message : 'Задача повторки недоступна', 'forbidden', 403); });
    if (Number(a.dealId) !== r.dealId) throw new TaskerError('Сделка не совпадает с задачей повторки', 'forbidden', 403);
    return;
  }
  const [{ fetchBigTask, taskPeople }, { bigActor }, { canSeeTask }, { BIG_DEALS_GROUP_IDS }] = await Promise.all([
    import('@/features/big-deals-kanban/engine/actions'), import('@/features/big-deals-kanban/engine/actor'),
    import('@/features/big-deals-kanban/engine/visibility'), import('@/features/big-deals-kanban/engine/config'),
  ]);
  const t = await fetchBigTask(r.sourceTaskId, []);
  if (!t || !BIG_DEALS_GROUP_IDS.includes(Number(t.groupId))) throw new TaskerError('Задача БЧ не найдена', 'forbidden', 403);
  if (!canSeeTask(await taskPeople(t), await bigActor(session))) throw new TaskerError('Задача не в вашей зоне', 'forbidden', 403);
  const deal = (t.ufCrmTask ?? []).map(x => /^D_(\d+)$/.exec(String(x))?.[1]).find(Boolean);
  if (Number(deal) !== r.dealId) throw new TaskerError('Сделка не совпадает с задачей БЧ', 'forbidden', 403);
}

export async function createLogistTask(session: SessionUser, raw: unknown): Promise<LogistTaskResponse> {
  if (!hasPerm(session, 'section.repeat_kanban') && !hasPerm(session, 'action.tasker.assign')) {
    throw new TaskerError('Нет доступа к канбанам', 'forbidden', 403);
  }
  let r: LogistTaskRequest;
  try { r = parseLogistTask(raw); } catch (e) {
    if (e instanceof LogistTaskInputError) throw new TaskerError(e.message);
    throw e;
  }
  const creatorBx = session.bitrixUserId ? String(session.bitrixUserId) : null;
  if (!creatorBx) throw new TaskerError('Аккаунт не привязан к сотруднику Битрикса — постановщика нет', 'forbidden', 403);

  const marker = `${LOGIST_TASK_MARKER_PREFIX}-${r.clientKey.replace(/[^\w]/g, '').slice(0, 24)}`;
  const existing = await systemDb().query<{ id: string; bitrix_task_id: string | null; executor_name: string | null }>(
    `SELECT id, bitrix_task_id, executor_name FROM tasker_tasks WHERE marker = $1`, [marker]);
  if (existing.rows[0]) {
    const x = existing.rows[0];
    return { taskerTaskId: Number(x.id), bitrixTaskId: x.bitrix_task_id ? Number(x.bitrix_task_id) : null, duplicate: true, logistName: x.executor_name ?? '', warning: null };
  }

  await assertSource(session, r);
  const { listPickableLogists } = await import('@/features/logist-kanban/engine/org/pick');
  const logist = (await listPickableLogists(null, 'heads')).find(x => x.bitrixId === r.logistBitrixId);
  if (!logist) throw new TaskerError('Этого сотрудника нет среди логистов — выберите из списка');

  const settings = await loadSettings();
  if (!settings.groupId) throw new TaskerError(NOT_CONFIGURED_MESSAGE, 'not_configured', 409);
  const topic = (await loadMetricDefs()).find(m => m.id === TASKER_DEAL_TOPIC_ID);
  if (!topic) throw new TaskerError('Задачи по сделкам ещё не включены: не накачена миграция 289', 'not_configured', 409);
  const snap = (await loadDealSnapshots([r.dealId])).get(r.dealId) ?? null;

  const deadlineIso = toMskIso(r.deadline);
  if (Date.parse(deadlineIso) < Date.now()) throw new TaskerError('Срок уже прошёл — выберите дату позже');
  const controlDate = r.deadline;
  const title = logistTaskTitle(r, snap?.client ?? null);
  const body = logistTodo(r);
  const ins = await systemDb().query<{ id: string }>(
    `INSERT INTO tasker_tasks (marker, manager_bitrix_id, manager_name, rop_bitrix_id, rop_name, director_bitrix_id, director_name,
        creator_bitrix_id, creator_user_id, creator_name, dept_name, metric_id, period_from, period_to, snapshot, target, template_id,
        title, body, deadline, duration_min, control_date, kind, executor_bitrix_id, executor_name, auditor_ids, deal_id, deal_snapshot)
     VALUES ($1,$2,$3,NULL,NULL,NULL,NULL,$4,$5,$6,NULL,$7,$8,$8,$9::jsonb,NULL,NULL,$10,$11,$12,30,$13,'deal',$2,$3,'{}'::text[],$14,$15::jsonb)
     ON CONFLICT (marker) DO NOTHING
     RETURNING id`,
    [marker, logist.bitrixId, logist.name, creatorBx, session.id, session.displayName, topic.id, mskToday(), JSON.stringify(EMPTY_SNAPSHOT),
      title, body, deadlineIso, controlDate, r.dealId, JSON.stringify(snap ? { ...snap, source: {
        board: r.board, taskId: r.sourceTaskId,
        bitrixUrl: `${portalBaseUrl()}/company/personal/user/0/tasks/task/view/${r.sourceTaskId}/`,
        appPath: `/${r.board === 'big' ? 'big-deals-kanban' : 'repeat-kanban'}?task=${r.sourceTaskId}`,
      } } : null)]);
  if (!ins.rows[0]) {
    // гонка двух нажатий: вторая вставка уступила первой
    const x = (await systemDb().query<{ id: string; bitrix_task_id: string | null }>(`SELECT id, bitrix_task_id FROM tasker_tasks WHERE marker = $1`, [marker])).rows[0]!;
    return { taskerTaskId: Number(x.id), bitrixTaskId: x.bitrix_task_id ? Number(x.bitrix_task_id) : null, duplicate: true, logistName: logist.name, warning: null };
  }
  const taskId = Number(ins.rows[0].id);
  await markCreated(taskId, { control: true, deadline: deadlineIso });

  const portal = portalBaseUrl(), app = appBaseUrl();
  const textCtx = {
    dealTitle: snap?.title ?? null, client: snap?.client ?? null, dealUrl: dealUrl(r.dealId),
    sourceUrl: `${portal}/company/personal/user/0/tasks/task/view/${r.sourceTaskId}/`,
    appUrl: `${app}/${r.board === 'big' ? 'big-deals-kanban' : 'repeat-kanban'}?task=${r.sourceTaskId}`,
    taskerUrl: `${app}/tasker?task=${taskId}`, marker,
  };
  const fields: Record<string, unknown> = {
    TITLE: title,
    DESCRIPTION: logistTaskDescription(r, textCtx),
    RESPONSIBLE_ID: Number(logist.bitrixId),
    CREATED_BY: Number(creatorBx),
    TAGS: [topic.tag],
    DEADLINE: bxDate(deadlineIso),
    TASK_CONTROL: 'Y',
    ALLOW_CHANGE_DEADLINE: 'N',
    UF_CRM_TASK: [`D_${r.dealId}`],
  };
  const ops: BxOp[] = [
    { op: 'create_task', fields, marker, creatorBitrixId: creatorBx },
    { op: 'comment', text: todoMessage(logistChatBody(r, textCtx), deadlineIso, marker), authorBitrixId: creatorBx, dedupeTag: todoTag(marker) },
  ];
  const values: string[] = [];
  const params: unknown[] = [taskId];
  ops.forEach((op, i) => { values.push(`($1, $${2 * i + 2}, $${2 * i + 3}::jsonb)`); params.push(op.op, JSON.stringify(op)); });
  await systemDb().query(`INSERT INTO tasker_bx_outbox (task_id, op, payload) VALUES ${values.join(', ')}`, params);
  const res = await drainTask(taskId, { force: true }).catch(e => ({ done: 0, error: e instanceof Error ? e.message : String(e) }));
  invalidateLive(settings.groupId);
  const bx = await systemDb().query<{ bitrix_task_id: string | null }>(`SELECT bitrix_task_id FROM tasker_tasks WHERE id = $1`, [taskId]);
  const bitrixTaskId = bx.rows[0]?.bitrix_task_id ? Number(bx.rows[0].bitrix_task_id) : null;
  return {
    taskerTaskId: taskId, bitrixTaskId, duplicate: false, logistName: logist.name,
    warning: res.error ? `Задача сохранена в Задачнике, но Битрикс пока не принял (${res.error}) — повторим автоматически` : null,
  };
}

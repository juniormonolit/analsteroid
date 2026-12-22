// «Большой чек по газобетону» — фоновая задача (instrumentation.ts → scheduleBigGasbeton, имя для BACKGROUND_JOBS_ALLOW:
// «bigGasbeton»). Тик раз в 5 минут (и сразу после того, как менеджер указал адрес — address.ts), один исполнитель на кластер
// (advisory lock). Схема v2 (15.12):
//   шаг 1: новая задача БЧ (робот Битрикса), сумма ≥ порога, основная группа сделки «Газобетон» → задача Задачника ПО СДЕЛКЕ
//          менеджеру сделки «Укажите адрес объекта» (маркер TSK-bga<id БЧ>, без контроля — менеджер закрывает сам, но
//          только с адресом: patch.ts; закрытую в Битриксе без адреса возвращает noReportReopen.ts) + сообщение менеджеру;
//   шаг 2: адрес получен → задача по сделке отделу «Газобетон» (маркер TSK-bg<id БЧ>, контроль постановщика, автопроверка
//          к сроку) + сообщение исполнителю. Просрочил менеджер — шаг 2 не наступает.
// Дубли: отметка big_gasbeton_marks (PK = id задачи БЧ) + детерминированные маркеры (tasker_tasks.marker UNIQUE); вставка
// задачи, очереди в Битрикс и отметки — одной транзакцией. Отметки схемы v1 (14.12, задача отделу сразу) не трогаем.
// Задним числом не создаём: отсечка tasker_settings.big_gasbeton.v2_since (миграция 328 или первый тик).
// Миграции 327/328 не накачены (42P01/42703) — молчим.
import { analyticsDb, systemDb } from '@/lib/db/clients';
import { getEmployeeDirectory } from '@/lib/org/employeeDirectory';
import { bx, sendBitrixBotMessage } from '@/lib/bitrix/notify';
import { parseAddressCoords } from '@/lib/bitrix/addressUtils';
import { TASKER_DEAL_TOPIC_ID, type TaskerDealSnapshot } from '@/features/tasker/types';
import { appBaseUrl, bxDate, loadMetricDefs, loadSettings, mskToday } from '@/features/tasker/engine/config';
import { drainTask, type BxOp } from '@/features/tasker/engine/bitrix';
import { markCreated } from '@/features/tasker/engine/deadlines';
import { invalidateLive } from '@/features/tasker/engine/live';
import { loadDealSnapshots, todoMessage, todoTag } from '@/features/tasker/engine/dealTasks';
import { ropOfManager } from '@/features/repeat-kanban/engine/createDeal';
import { dealUrl, taskUrl } from '../engine/config';
import { fetchCreatedSince } from '../engine/load';
import { crmReadWebhook } from '../engine/rest';
import { dealIdOf, fetchDealGroups, taskAmountOf } from '../engine/enrich';
import {
  ADDRESS_TITLE, GASBETON_TITLE, addressBody, addressBotMessage, addressDescription, gasbetonBody, gasbetonBotMessage, gasbetonDescription,
  parseGasbetonSettings, prefillAddress, type GasbetonFacts, type GasbetonSettings,
} from './rules';
import {
  runGasbeton, type GasbetonAddressed, type GasbetonDeps, type GasbetonMark, type GasbetonPerson, type GasbetonPrepared, type GasbetonRunResult,
} from './run';

export const GASBETON_CHANNEL = 'big_gasbeton' as const;
const SETTINGS_KEY = 'big_gasbeton';
const EMPTY_SNAPSHOT = { value: null, deptAvg: null, ownAvg6m: null, deptName: null, enoughData: false };
type NotifyState = 'sent' | 'disabled' | 'failed';

const appTaskUrl = (id: number) => `${appBaseUrl()}/tasker?task=${id}`;

/** Настройки; нет отсечки v2_since — ставим «сейчас» (первый запуск v2: всё, что создано раньше, по v2 не идёт). */
async function loadGasbetonSettings(): Promise<GasbetonSettings> {
  const r = await systemDb().query<{ value: unknown }>(`SELECT value FROM tasker_settings WHERE key = $1`, [SETTINGS_KEY]);
  const s = parseGasbetonSettings(r.rows[0]?.value);
  if (s.v2Since) return s;
  const v2Since = new Date().toISOString();
  await systemDb().query(
    `INSERT INTO tasker_settings (key, value, updated_at) VALUES ($1, $2::jsonb, now())
     ON CONFLICT (key) DO UPDATE SET value = tasker_settings.value || $2::jsonb, updated_at = now()
      WHERE tasker_settings.value->>'v2_since' IS NULL`,
    [SETTINGS_KEY, JSON.stringify({ v2_since: v2Since })]);
  console.log(`[bigGasbeton] отсечка схемы v2 поставлена: ${v2Since}`);
  return { ...s, v2Since: null }; // этот тик пропускаем — со следующего работаем от отсечки
}

/** Товары сделки с количеством (sa.deals.products), без услуг и доставки. */
async function dealProducts(dealIds: number[]): Promise<Map<number, { name: string; quantity: string | null }[]>> {
  const out = new Map<number, { name: string; quantity: string | null }[]>();
  if (!dealIds.length) return out;
  const r = await analyticsDb().query<{ deal_id: string; name: string; quantity: string | null }>(
    `SELECT d.deal_id::text AS deal_id, p->>'name' AS name, nullif(p->>'quantity', '') AS quantity
       FROM sa.deals d, jsonb_array_elements(CASE WHEN jsonb_typeof(d.products) = 'array' THEN d.products ELSE '[]'::jsonb END) p
      WHERE d.deal_id = ANY($1::bigint[]) AND nullif(btrim(p->>'name'), '') IS NOT NULL
        AND coalesce(p->>'type', '') <> 'услуга' AND coalesce(p->>'head_group_name', '') !~* '^(доставка|перевозка|услуг)'`,
    [dealIds]);
  for (const x of r.rows) {
    const q = x.quantity !== null && Number.isFinite(Number(x.quantity)) ? String(Number(x.quantity)) : x.quantity;
    const list = out.get(Number(x.deal_id)) ?? [];
    list.push({ name: x.name.trim(), quantity: q });
    out.set(Number(x.deal_id), list);
  }
  return out;
}

const factsOf = (bigTaskId: number, dealId: number, amount: number | null, snap: TaskerDealSnapshot, products: { name: string; quantity: string | null }[]): GasbetonFacts => ({
  client: snap.client, amount, manager: snap.managerName, products,
  dealId, dealTitle: snap.title, dealUrl: dealUrl(dealId), bigTaskId, bigTaskUrl: taskUrl(bigTaskId),
});

async function candidates(sinceIso: string): Promise<GasbetonPrepared[]> {
  const raw = await fetchCreatedSince(sinceIso);
  if (!raw.length) return [];
  const dealIds = [...new Set(raw.map(t => dealIdOf(t.ufCrmTask)).filter((x): x is number => !!x))];
  const groups = await fetchDealGroups(dealIds);
  if (!groups) throw new Error('sa.deals недоступна — ждём следующего тика');
  const [snaps, products] = await Promise.all([loadDealSnapshots(dealIds), dealProducts(dealIds)]);
  return raw.map(t => {
    const bigTaskId = Number(t.id);
    const dealId = dealIdOf(t.ufCrmTask);
    const amount = taskAmountOf(t.description, t.ufAuto593587150308);
    const snap = dealId ? snaps.get(dealId) : undefined;
    const g = dealId ? groups.get(dealId) : undefined;
    // Менеджер — сделки (у проданных там заморожен продавец, это и нужно); нет — ответственный задачи БЧ.
    const manager: GasbetonPerson | null = snap?.managerId
      ? { id: String(snap.managerId), name: snap.managerName ?? `#${snap.managerId}` }
      : t.responsibleId ? { id: String(t.responsibleId), name: t.responsible?.name ?? `#${t.responsibleId}` } : null;
    return {
      bigTaskId, dealId, createdAt: new Date(t.createdDate).toISOString(), amount,
      // Сделки ещё нет в sa.deals (n8n не довёз) — группа неизвестна: undefined → «ждём».
      headGroup: g ? g.head : undefined,
      facts: dealId && snap ? factsOf(bigTaskId, dealId, amount, snap, products.get(dealId) ?? []) : null,
      manager, dealSnapshot: snap,
    };
  });
}

async function marks(ids: number[]): Promise<Map<number, GasbetonMark>> {
  const r = await systemDb().query<{
    big_task_id: string; scheme: 'v1' | 'v2'; manager_task_id: string | null; manager_notify_state: NotifyState | null;
    address: string | null; tasker_task_id: string | null; notify_state: NotifyState | null;
  }>(`SELECT big_task_id, scheme, manager_task_id, manager_notify_state, address, tasker_task_id, notify_state
        FROM big_gasbeton_marks WHERE big_task_id = ANY($1::bigint[])`, [ids]);
  return new Map(r.rows.map(x => [Number(x.big_task_id), {
    bigTaskId: Number(x.big_task_id), scheme: x.scheme, managerTaskId: x.manager_task_id ? Number(x.manager_task_id) : null,
    managerNotify: x.manager_notify_state, address: x.address,
    taskerTaskId: x.tasker_task_id ? Number(x.tasker_task_id) : null, notify: x.notify_state,
  }]));
}

async function claim(c: GasbetonPrepared): Promise<void> {
  await systemDb().query(
    `INSERT INTO big_gasbeton_marks (big_task_id, deal_id, amount, product_group, scheme, manager_bitrix_id) VALUES ($1, $2, $3, $4, 'v2', $5)
     ON CONFLICT (big_task_id) DO NOTHING`, [c.bigTaskId, c.dealId, c.amount, c.headGroup ?? null, c.manager?.id ?? null]);
}

/** Адрес из сделки (UF_ADDRESS_COORDS) — подставить менеджеру заранее. Сбой Битрикса — без подсказки. */
async function dealAddress(dealId: number): Promise<string | null> {
  try {
    const r = await bx(crmReadWebhook(), 'crm.deal.list', { filter: { ID: dealId }, select: ['ID', 'UF_ADDRESS_COORDS'] }) as { result?: { UF_ADDRESS_COORDS?: string | null }[] };
    return prefillAddress(parseAddressCoords(r.result?.[0]?.UF_ADDRESS_COORDS ?? null).address);
  } catch (e) {
    console.warn('[bigGasbeton] адрес сделки не прочитан:', e instanceof Error ? e.message : e);
    return null;
  }
}

/** Исполнитель шага 2: executor_id из настроек, иначе — единственный действующий сотрудник с такой фамилией в оргструктуре. */
async function resolveExecutor(s: GasbetonSettings): Promise<GasbetonPerson | null> {
  const r = await analyticsDb().query<{ id: string; name: string }>(
    `SELECT DISTINCT manager_bitrix_user_id::text AS id, manager_name AS name FROM sa.org_resolved_hierarchy
      WHERE ${s.executorId ? 'manager_bitrix_user_id::text = $1' : 'manager_name ILIKE $1'}`,
    [s.executorId ?? `%${s.executorName}%`]).catch(() => ({ rows: [] as { id: string; name: string }[] }));
  const sys = r.rows.length ? r : await systemDb().query<{ id: string; name: string }>(
    `SELECT bitrix_user_id::text AS id, name FROM public.employees
      WHERE is_active AND ${s.executorId ? 'bitrix_user_id::text = $1' : 'name ILIKE $1'}`,
    [s.executorId ?? `%${s.executorName}%`]).catch(() => ({ rows: [] as { id: string; name: string }[] }));
  const uniq = [...new Map(sys.rows.map(x => [x.id, x])).values()];
  if (s.executorId) return { id: s.executorId, name: uniq[0]?.name ?? s.executorName };
  if (uniq.length !== 1) {
    console.warn(`[bigGasbeton] исполнитель «${s.executorName}»: найдено ${uniq.length} (${uniq.map(x => `${x.id} ${x.name}`).join('; ')}) — задайте executor_id`);
    return null;
  }
  return uniq[0];
}

/** Вставить задачу Задачника по сделке + очередь в Битрикс + id в отметку — одной транзакцией, идемпотентно по маркеру. */
async function insertDealTask(o: {
  s: GasbetonSettings; marker: string; executor: GasbetonPerson; bigTaskId: number; dealId: number; title: string; body: string;
  description: (taskId: number) => string; deadlineIso: string; control: boolean; dealSnapshot: unknown; markColumn: 'manager_task_id' | 'tasker_task_id';
  /** РОП менеджера — может закрыть задачу за него (22.12). У задачи отделу не ставим: её принимает постановщик. */
  rop?: GasbetonPerson | null;
}): Promise<{ taskId: number; inserted: boolean; groupId: number }> {
  const taskerSettings = await loadSettings();
  if (!taskerSettings.groupId) throw new Error('не настроен проект Задачника (tasker_settings.group_id)');
  const topic = (await loadMetricDefs()).find(m => m.id === TASKER_DEAL_TOPIC_ID);
  if (!topic) throw new Error('нет темы «Сделки» (миграция 289)');
  const dir = await getEmployeeDirectory().catch(() => new Map());
  const creatorName = dir.get(Number(o.s.creatorId))?.name ?? `#${o.s.creatorId}`;
  const auditors = [...new Set(o.s.auditorIds.filter(a => a !== o.executor.id && a !== o.s.creatorId))];
  const controlDate = new Date(o.deadlineIso).toLocaleString('sv-SE', { timeZone: 'Europe/Moscow' }).slice(0, 10);

  const client = await systemDb().connect();
  let taskId: number;
  let inserted = false;
  try {
    await client.query('BEGIN');
    const ins = await client.query<{ id: string }>(
      `INSERT INTO tasker_tasks (marker, manager_bitrix_id, manager_name, rop_bitrix_id, rop_name, director_bitrix_id, director_name,
          creator_bitrix_id, creator_user_id, creator_name, dept_name, metric_id, period_from, period_to, snapshot, target, template_id,
          title, body, deadline, duration_min, control_date, kind, executor_bitrix_id, executor_name, auditor_ids, deal_id, deal_snapshot)
       VALUES ($1,$2,$3,$17,$18,$4,$5,$4,NULL,$5,$6,$7,$8,$8,$9::jsonb,NULL,NULL,$10,$11,$12,30,$13,'deal',$2,$3,$14::text[],$15,$16::jsonb)
       ON CONFLICT (marker) DO NOTHING
       RETURNING id`,
      [o.marker, o.executor.id, o.executor.name, o.s.creatorId, creatorName, null, topic.id, mskToday(), JSON.stringify(EMPTY_SNAPSHOT),
        o.title, o.body, o.deadlineIso, controlDate, auditors, o.dealId, JSON.stringify(o.dealSnapshot ?? null),
        o.rop?.id ?? null, o.rop?.name ?? null]);
    if (ins.rows[0]) {
      taskId = Number(ins.rows[0].id);
      inserted = true;
      const fields: Record<string, unknown> = {
        TITLE: o.title,
        DESCRIPTION: o.description(taskId),
        RESPONSIBLE_ID: Number(o.executor.id),
        CREATED_BY: Number(o.s.creatorId),
        ...(auditors.length ? { AUDITORS: auditors.map(Number) } : {}),
        TAGS: [topic.tag],
        DEADLINE: bxDate(o.deadlineIso),
        TASK_CONTROL: o.control ? 'Y' : 'N',
        ALLOW_CHANGE_DEADLINE: 'N',
        UF_CRM_TASK: [`D_${o.dealId}`],
      };
      const ops: BxOp[] = [
        { op: 'create_task', fields, marker: o.marker, creatorBitrixId: o.s.creatorId },
        { op: 'comment', text: todoMessage(o.body, o.deadlineIso, o.marker), authorBitrixId: o.s.creatorId, dedupeTag: todoTag(o.marker) },
      ];
      // = enqueue() из tasker/engine/bitrix.ts, но в этой же транзакции: задача без очереди в Битрикс не останется.
      const values: string[] = [];
      const params: unknown[] = [taskId];
      ops.forEach((op, i) => { values.push(`($1, $${2 * i + 2}, $${2 * i + 3}::jsonb)`); params.push(op.op, JSON.stringify(op)); });
      await client.query(`INSERT INTO tasker_bx_outbox (task_id, op, payload) VALUES ${values.join(', ')}`, params);
    } else {
      const ex = await client.query<{ id: string }>(`SELECT id FROM tasker_tasks WHERE marker = $1`, [o.marker]);
      taskId = Number(ex.rows[0].id);
    }
    await client.query(`UPDATE big_gasbeton_marks SET ${o.markColumn} = $2 WHERE big_task_id = $1`, [o.bigTaskId, taskId]);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  if (inserted) {
    await markCreated(taskId, { control: o.control, deadline: o.deadlineIso });
    const r = await drainTask(taskId, { force: true }).catch(e => ({ done: 0, error: e instanceof Error ? e.message : String(e) }));
    if (r.error) console.warn(`[bigGasbeton] задача #${taskId}: Битрикс пока не принял (${r.error}) — дошлёт tasker`);
    invalidateLive(taskerSettings.groupId);
  }
  return { taskId, inserted, groupId: taskerSettings.groupId };
}

function makeCreateManagerTask(s: GasbetonSettings): GasbetonDeps['createManagerTask'] {
  return async ({ candidate: c, facts, manager, deadlineIso, marker }) => {
    const prefill = c.dealId ? await dealAddress(c.dealId) : null;
    // Подсказка адреса — в снимке сделки задачи: окно Задачника подставит её в поле «Адрес объекта».
    const snapshot = c.dealSnapshot ? { ...(c.dealSnapshot as object), objectAddressPrefill: prefill } : null;
    // РОП менеджера закрывает задачу с адресом наравне с ним (просьба 22.12). Не нашли — задача ставится без РОПа, как раньше.
    const ropId = await ropOfManager(manager.id).catch(() => null);
    const rop = ropId && ropId !== manager.id
      ? { id: ropId, name: (await getEmployeeDirectory().catch(() => new Map())).get(Number(ropId))?.name ?? `#${ropId}` } : null;
    const r = await insertDealTask({
      rop, s, marker, executor: manager, bigTaskId: c.bigTaskId, dealId: c.dealId!, title: ADDRESS_TITLE, body: addressBody(facts, prefill),
      description: id => addressDescription(facts, { appTaskUrl: appTaskUrl(id), marker, prefill }), deadlineIso,
      // Без контроля: менеджер закрывает сам — но только с адресом (patch.ts); приёмка Осиповым не нужна.
      control: false, dealSnapshot: snapshot, markColumn: 'manager_task_id',
    });
    if (r.inserted) console.log(`[bigGasbeton] задача БЧ #${c.bigTaskId} (сделка #${c.dealId}, ${c.amount} ₽) → менеджеру ${manager.name}: адрес объекта, задача #${r.taskId}, срок ${deadlineIso}`);
    return r.taskId;
  };
}

function makeCreateTask(s: GasbetonSettings): GasbetonDeps['createTask'] {
  return async ({ bigTaskId, dealId, facts, dealSnapshot, executor, deadlineIso, marker }) => {
    const r = await insertDealTask({
      s, marker, executor, bigTaskId, dealId, title: GASBETON_TITLE, body: gasbetonBody(facts),
      description: id => gasbetonDescription(facts, { appTaskUrl: appTaskUrl(id), marker }), deadlineIso,
      control: true, // как у задач по сделке: завершённую исполнителем принимает постановщик
      dealSnapshot, markColumn: 'tasker_task_id',
    });
    if (r.inserted) console.log(`[bigGasbeton] задача БЧ #${bigTaskId}: адрес «${facts.address}» → задача отделу #${r.taskId}, срок ${deadlineIso}`);
    return r.taskId;
  };
}

async function addressed(): Promise<GasbetonAddressed[]> {
  const r = await systemDb().query<{ big_task_id: string; deal_id: string; amount: string | null; address: string; tasker_task_id: string | null; notify_state: NotifyState | null }>(
    `SELECT big_task_id, deal_id, amount, address, tasker_task_id, notify_state FROM big_gasbeton_marks
      WHERE scheme = 'v2' AND address IS NOT NULL AND deal_id IS NOT NULL AND address_at > now() - interval '14 days'
        AND (tasker_task_id IS NULL OR notify_state IS NULL OR notify_state = 'failed')
      ORDER BY address_at LIMIT 20`);
  return r.rows.map(x => ({
    bigTaskId: Number(x.big_task_id), dealId: Number(x.deal_id), amount: x.amount === null ? null : Number(x.amount), address: x.address,
    taskerTaskId: x.tasker_task_id ? Number(x.tasker_task_id) : null, notify: x.notify_state,
  }));
}

async function factsFor(a: GasbetonAddressed): Promise<{ facts: GasbetonFacts; dealSnapshot?: unknown } | null> {
  const [snaps, products] = await Promise.all([loadDealSnapshots([a.dealId]), dealProducts([a.dealId])]);
  const snap = snaps.get(a.dealId);
  if (!snap) return null;
  return { facts: factsOf(a.bigTaskId, a.dealId, a.amount, snap, products.get(a.dealId) ?? []), dealSnapshot: snap };
}

async function send(to: string, text: string, taskId: number, kind: string): Promise<NotifyState> {
  try {
    const id = await sendBitrixBotMessage(to, text, undefined, GASBETON_CHANNEL, { kind, entityType: 'tasker_task', entityId: String(taskId) });
    return id > 0 ? 'sent' : 'disabled';
  } catch (e) {
    console.warn('[bigGasbeton] сообщение не ушло:', e instanceof Error ? e.message : e);
    return 'failed';
  }
}

const setState = (column: 'manager_notify_state' | 'notify_state') => async (bigTaskId: number, state: NotifyState): Promise<void> => {
  await systemDb().query(
    `UPDATE big_gasbeton_marks SET ${column} = $2${column === 'notify_state' ? `, notified_at = CASE WHEN $2 = 'sent' THEN now() ELSE notified_at END` : ''}
      WHERE big_task_id = $1`, [bigTaskId, state]);
};

export async function bigGasbetonTick(): Promise<GasbetonRunResult | null> {
  const lockClient = await systemDb().connect();
  try {
    const lock = await lockClient.query<{ ok: boolean }>(`SELECT pg_try_advisory_lock(hashtext('big_gasbeton_job')) AS ok`);
    if (!lock.rows[0]?.ok) return null;
    try {
      const s = await loadGasbetonSettings();
      return await runGasbeton(s, {
        now: () => new Date(), candidates, marks, claim,
        createManagerTask: makeCreateManagerTask(s),
        notifyManager: (to, f, id, dl) => send(to, addressBotMessage(f, appTaskUrl(id), dl), id, 'big_gasbeton_address'),
        setManagerNotify: setState('manager_notify_state'),
        addressed, factsFor, createTask: makeCreateTask(s),
        executor: () => resolveExecutor(s),
        notify: (to, f, id) => send(to, gasbetonBotMessage(f, appTaskUrl(id)), id, GASBETON_CHANNEL),
        setNotify: setState('notify_state'),
      });
    } finally {
      await lockClient.query(`SELECT pg_advisory_unlock(hashtext('big_gasbeton_job'))`).catch(() => {});
    }
  } finally {
    lockClient.release();
  }
}

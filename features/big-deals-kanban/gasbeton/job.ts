// «Большой чек по газобетону» — фоновая задача (instrumentation.ts → scheduleBigGasbeton, имя для BACKGROUND_JOBS_ALLOW:
// «bigGasbeton»). Тик раз в 5 минут, один исполнитель на кластер (advisory lock):
//   новые задачи БЧ (робот Битрикса) → сумма ≥ порога и основная товарная группа сделки «Газобетон» →
//   задача Задачника ПО СДЕЛКЕ (kind = 'deal', тот же механизм, что dealTasks.ts: outbox → Битрикс, автопроверка к сроку,
//   контроль постановщика, закрытие с отчётом «Что сделано») + личное сообщение бота «Аналитик» исполнителю.
// Дубли: отметка big_gasbeton_marks (PK = id задачи БЧ) + детерминированный маркер задачи Задачника (marker UNIQUE),
// вставка задачи и отметки — одной транзакцией. Задним числом не создаём: отсечка tasker_settings.big_gasbeton.since
// (ставит миграция 327 или первый тик). Настройки (порог, группа, люди, время срока) — tasker_settings 'big_gasbeton'.
// Миграция 327 не накачена (42P01) — молчим.
import { analyticsDb, systemDb } from '@/lib/db/clients';
import { getEmployeeDirectory } from '@/lib/org/employeeDirectory';
import { sendBitrixBotMessage } from '@/lib/bitrix/notify';
import { TASKER_DEAL_TOPIC_ID, type TaskerDealSnapshot } from '@/features/tasker/types';
import { appBaseUrl, bxDate, loadMetricDefs, loadSettings, mskToday } from '@/features/tasker/engine/config';
import { drainTask, type BxOp } from '@/features/tasker/engine/bitrix';
import { markCreated } from '@/features/tasker/engine/deadlines';
import { invalidateLive } from '@/features/tasker/engine/live';
import { loadDealSnapshots, todoMessage, todoTag } from '@/features/tasker/engine/dealTasks';
import { dealUrl, taskUrl } from '../engine/config';
import { fetchCreatedSince } from '../engine/load';
import { dealIdOf, fetchDealGroups, taskAmountOf } from '../engine/enrich';
import {
  GASBETON_TITLE, gasbetonBody, gasbetonBotMessage, gasbetonDescription, parseGasbetonSettings,
  type GasbetonFacts, type GasbetonSettings,
} from './rules';
import { runGasbeton, type GasbetonDeps, type GasbetonMark, type GasbetonPrepared, type GasbetonRunResult } from './run';

export const GASBETON_CHANNEL = 'big_gasbeton' as const;
const SETTINGS_KEY = 'big_gasbeton';
const EMPTY_SNAPSHOT = { value: null, deptAvg: null, ownAvg6m: null, deptName: null, enoughData: false };

const appTaskUrl = (id: number) => `${appBaseUrl()}/tasker?task=${id}`;

/** Настройки; нет отсечки since — ставим «сейчас» (первый запуск: всё, что создано раньше, не трогаем). */
async function loadGasbetonSettings(): Promise<GasbetonSettings> {
  const r = await systemDb().query<{ value: unknown }>(`SELECT value FROM tasker_settings WHERE key = $1`, [SETTINGS_KEY]);
  const s = parseGasbetonSettings(r.rows[0]?.value);
  if (s.since) return s;
  const since = new Date().toISOString();
  await systemDb().query(
    `INSERT INTO tasker_settings (key, value, updated_at) VALUES ($1, $2::jsonb, now())
     ON CONFLICT (key) DO UPDATE SET value = tasker_settings.value || $2::jsonb, updated_at = now()
      WHERE NOT (tasker_settings.value ? 'since') OR tasker_settings.value->>'since' IS NULL`,
    [SETTINGS_KEY, JSON.stringify({ since })]);
  console.log(`[bigGasbeton] отсечка «только новые» поставлена: ${since}`);
  return { ...s, since: null }; // этот тик пропускаем — со следующего работаем от отсечки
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
    const facts: GasbetonFacts | null = dealId && snap ? {
      client: snap.client, amount, manager: snap.managerName, products: products.get(dealId) ?? [],
      dealId, dealTitle: snap.title, dealUrl: dealUrl(dealId), bigTaskId, bigTaskUrl: taskUrl(bigTaskId),
    } : null;
    return {
      bigTaskId, dealId, createdAt: new Date(t.createdDate).toISOString(), amount,
      // Сделки ещё нет в sa.deals (n8n не довёз) — группа неизвестна: undefined → «ждём».
      headGroup: g ? g.head : undefined,
      facts, dealSnapshot: snap,
    };
  });
}

async function marks(ids: number[]): Promise<Map<number, GasbetonMark>> {
  const r = await systemDb().query<{ big_task_id: string; tasker_task_id: string | null; notify_state: GasbetonMark['notify'] }>(
    `SELECT big_task_id, tasker_task_id, notify_state FROM big_gasbeton_marks WHERE big_task_id = ANY($1::bigint[])`, [ids]);
  return new Map(r.rows.map(x => [Number(x.big_task_id), {
    bigTaskId: Number(x.big_task_id), taskerTaskId: x.tasker_task_id ? Number(x.tasker_task_id) : null, notify: x.notify_state,
  }]));
}

async function claim(c: GasbetonPrepared): Promise<void> {
  await systemDb().query(
    `INSERT INTO big_gasbeton_marks (big_task_id, deal_id, amount, product_group) VALUES ($1, $2, $3, $4)
     ON CONFLICT (big_task_id) DO NOTHING`, [c.bigTaskId, c.dealId, c.amount, c.headGroup ?? null]);
}

/** Исполнитель: executor_id из настроек, иначе — единственный действующий сотрудник с такой фамилией в оргструктуре. */
async function resolveExecutor(s: GasbetonSettings): Promise<{ id: string; name: string } | null> {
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

function makeCreateTask(s: GasbetonSettings): GasbetonDeps['createTask'] {
  return async ({ candidate: c, facts, executor, deadlineIso, marker }) => {
    const taskerSettings = await loadSettings();
    if (!taskerSettings.groupId) throw new Error('не настроен проект Задачника (tasker_settings.group_id)');
    const topic = (await loadMetricDefs()).find(m => m.id === TASKER_DEAL_TOPIC_ID);
    if (!topic) throw new Error('нет темы «Сделки» (миграция 289)');
    const dir = await getEmployeeDirectory().catch(() => new Map());
    const creatorName = dir.get(Number(s.creatorId))?.name ?? `#${s.creatorId}`;
    const auditors = [...new Set(s.auditorIds.filter(a => a !== executor.id && a !== s.creatorId))];
    const controlDate = new Date(deadlineIso).toLocaleString('sv-SE', { timeZone: 'Europe/Moscow' }).slice(0, 10);
    const today = mskToday();
    const body = gasbetonBody(facts);
    const snapshot = (c.dealSnapshot ?? null) as TaskerDealSnapshot | null;

    const client = await systemDb().connect();
    let taskId: number;
    let inserted = false;
    try {
      await client.query('BEGIN');
      const ins = await client.query<{ id: string }>(
        `INSERT INTO tasker_tasks (marker, manager_bitrix_id, manager_name, rop_bitrix_id, rop_name, director_bitrix_id, director_name,
            creator_bitrix_id, creator_user_id, creator_name, dept_name, metric_id, period_from, period_to, snapshot, target, template_id,
            title, body, deadline, duration_min, control_date, kind, executor_bitrix_id, executor_name, auditor_ids, deal_id, deal_snapshot)
         VALUES ($1,$2,$3,NULL,NULL,$4,$5,$4,NULL,$5,$6,$7,$8,$8,$9::jsonb,NULL,NULL,$10,$11,$12,30,$13,'deal',$2,$3,$14::text[],$15,$16::jsonb)
         ON CONFLICT (marker) DO NOTHING
         RETURNING id`,
        [marker, executor.id, executor.name, s.creatorId, creatorName, s.productGroup, topic.id, today, JSON.stringify(EMPTY_SNAPSHOT),
          GASBETON_TITLE, body, deadlineIso, controlDate, auditors, c.dealId, JSON.stringify(snapshot)]);
      if (ins.rows[0]) {
        taskId = Number(ins.rows[0].id);
        inserted = true;
        const fields: Record<string, unknown> = {
          TITLE: GASBETON_TITLE,
          DESCRIPTION: gasbetonDescription(facts, { appTaskUrl: appTaskUrl(taskId), marker }),
          RESPONSIBLE_ID: Number(executor.id),
          CREATED_BY: Number(s.creatorId),
          ...(auditors.length ? { AUDITORS: auditors.map(Number) } : {}),
          TAGS: [topic.tag],
          DEADLINE: bxDate(deadlineIso),
          TASK_CONTROL: 'Y', // как у задач по сделке: завершённую исполнителем принимает постановщик
          ALLOW_CHANGE_DEADLINE: 'N',
          UF_CRM_TASK: [`D_${c.dealId}`],
        };
        const ops: BxOp[] = [
          { op: 'create_task', fields, marker, creatorBitrixId: s.creatorId },
          { op: 'comment', text: todoMessage(body, deadlineIso, marker), authorBitrixId: s.creatorId, dedupeTag: todoTag(marker) },
        ];
        // = enqueue() из tasker/engine/bitrix.ts, но в этой же транзакции: задача без очереди в Битрикс не останется.
        const values: string[] = [];
        const params: unknown[] = [taskId];
        ops.forEach((o, i) => { values.push(`($1, $${2 * i + 2}, $${2 * i + 3}::jsonb)`); params.push(o.op, JSON.stringify(o)); });
        await client.query(`INSERT INTO tasker_bx_outbox (task_id, op, payload) VALUES ${values.join(', ')}`, params);
      } else {
        const ex = await client.query<{ id: string }>(`SELECT id FROM tasker_tasks WHERE marker = $1`, [marker]);
        taskId = Number(ex.rows[0].id);
      }
      await client.query(`UPDATE big_gasbeton_marks SET tasker_task_id = $2 WHERE big_task_id = $1`, [c.bigTaskId, taskId]);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    if (inserted) {
      await markCreated(taskId, { control: true, deadline: deadlineIso });
      const r = await drainTask(taskId, { force: true }).catch(e => ({ done: 0, error: e instanceof Error ? e.message : String(e) }));
      if (r.error) console.warn(`[bigGasbeton] задача #${taskId}: Битрикс пока не принял (${r.error}) — дошлёт tasker`);
      invalidateLive(taskerSettings.groupId);
      console.log(`[bigGasbeton] задача БЧ #${c.bigTaskId} (сделка #${c.dealId}, ${c.amount} ₽) → задача Задачника #${taskId}, срок ${deadlineIso}`);
    }
    return taskId;
  };
}

async function notify(executorId: string, facts: GasbetonFacts, taskerTaskId: number): Promise<'sent' | 'disabled' | 'failed'> {
  try {
    const id = await sendBitrixBotMessage(executorId, gasbetonBotMessage(facts, appTaskUrl(taskerTaskId)), undefined, GASBETON_CHANNEL,
      { kind: GASBETON_CHANNEL, entityType: 'tasker_task', entityId: String(taskerTaskId) });
    return id > 0 ? 'sent' : 'disabled';
  } catch (e) {
    console.warn('[bigGasbeton] сообщение не ушло:', e instanceof Error ? e.message : e);
    return 'failed';
  }
}

async function setNotify(bigTaskId: number, state: 'sent' | 'disabled' | 'failed'): Promise<void> {
  await systemDb().query(
    `UPDATE big_gasbeton_marks SET notify_state = $2, notified_at = CASE WHEN $2 = 'sent' THEN now() ELSE notified_at END WHERE big_task_id = $1`,
    [bigTaskId, state]);
}

export async function bigGasbetonTick(): Promise<GasbetonRunResult | null> {
  const lockClient = await systemDb().connect();
  try {
    const lock = await lockClient.query<{ ok: boolean }>(`SELECT pg_try_advisory_lock(hashtext('big_gasbeton_job')) AS ok`);
    if (!lock.rows[0]?.ok) return null;
    try {
      const s = await loadGasbetonSettings();
      return await runGasbeton(s, {
        now: () => new Date(), candidates, marks, claim, createTask: makeCreateTask(s),
        executor: () => resolveExecutor(s), notify, setNotify,
      });
    } finally {
      await lockClient.query(`SELECT pg_advisory_unlock(hashtext('big_gasbeton_job'))`).catch(() => {});
    }
  } finally {
    lockClient.release();
  }
}

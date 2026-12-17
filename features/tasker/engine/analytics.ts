// Аналитика Задачника — загрузка (GET /api/tasker/analytics). Расчёт — analyticsCore.ts (чистый).
//
// Откуда что (новых метрик нет, только то, что Задачник уже хранит):
//  • выборка — задачи, ПОСТАВЛЕННЫЕ за период (created_at, МСК), не отменённые, в зоне видимости доски (repo.visibilitySql);
//  • статус — deriveStatus/mapTask по tasker_tasks.bitrix_status (его переписывает синк со живым Битриксом, live.ts);
//  • «сдал» — запись outbox «status → done» (сдача из Монолитики), иначе done_at, иначе closed_at;
//  • «принято» — запись outbox «review accept», иначе closed_at (приняли в Битриксе); время приёмки считаем, только
//    если момент сдачи известен (сдали в Битриксе, а приняли в Монолитике — done_at = момент приёмки, такие пропускаем);
//  • «на доработку» — записи outbox «review return» (каждый возврат из Монолитики) + текущий returned_at (вернули в
//    Битриксе — журнал не ведётся, виден только последний, пока не сдали заново);
//  • «без отчёта» — как красная метка карточки (mapTask.noReport);
//  • показатель: «при постановке» = snapshot.value, «сейчас» = measured_value (автозамер, есть вердикт) или прогретое
//    «текущее» карточки (warm.ts readCurrent: с дня постановки по сегодня; нет в кэше — «нет данных»), цель = target.
import { systemDb } from '@/lib/db/clients';
import type { SessionUser } from '@/lib/auth/session';
import type { SessionScope } from '@/lib/org/sessionScope';
import type { AnaExecutorBy, AnaOption, AnaTaskInput, TaskerAnalyticsResponse } from '../analyticsTypes';
import { isMeasuredKind, TASKER_KIND_LABELS, type TaskerTaskKind } from '../types';
import { addDaysYmd, loadMetricDefs, loadSettings, mskToday } from './config';
import { TASK_COLUMNS, mapTask, visibilitySql, type TaskRow } from './repo';
import { readCurrent } from './warm';
import { computeAnalytics } from './analyticsCore';

export interface TaskerAnalyticsQuery {
  from: string; to: string;
  ropId: string | null;
  managerIds: string[];
  topicIds: string[];
  kind: TaskerTaskKind | null;
  executorBy: AnaExecutorBy;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 366;

/** Период по умолчанию — 30 дней по сегодня (МСК); не длиннее года. */
export function analyticsPeriod(fromRaw: string | null, toRaw: string | null): { from: string; to: string } {
  const today = mskToday();
  const to = toRaw && DAY.test(toRaw) ? toRaw : today;
  let from = fromRaw && DAY.test(fromRaw) ? fromRaw : addDaysYmd(to, -29);
  if (from > to) from = to;
  const floor = addDaysYmd(to, -(MAX_DAYS - 1));
  return { from: from < floor ? floor : from, to };
}

interface AnaRow extends TaskRow { returns_mono: string | number | null; accepted_mono: Date | null; submitted_mono: Date | null }

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);
const num = (v: unknown) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export async function buildTaskerAnalytics(session: SessionUser, scope: SessionScope, q: TaskerAnalyticsQuery): Promise<TaskerAnalyticsResponse> {
  const params: unknown[] = [q.from, q.to];
  const vis = visibilitySql(scope, session, params);
  // Журнал из outbox одним проходом на задачу (индекс tasker_bx_outbox_task_idx).
  const r = await systemDb().query<AnaRow>(
    `SELECT ${TASK_COLUMNS}, ob.returns_mono, ob.accepted_mono, ob.submitted_mono
       FROM tasker_tasks t
       LEFT JOIN LATERAL (
         SELECT count(*) FILTER (WHERE o.op = 'review' AND o.payload->>'action' = 'return') AS returns_mono,
                max(o.created_at) FILTER (WHERE o.op = 'review' AND o.payload->>'action' = 'accept') AS accepted_mono,
                max(o.created_at) FILTER (WHERE o.op = 'status' AND o.payload->>'target' = 'done') AS submitted_mono
           FROM tasker_bx_outbox o WHERE o.task_id = t.id
       ) ob ON TRUE
      WHERE t.cancelled_at IS NULL AND ${vis}
        AND (t.created_at AT TIME ZONE 'Europe/Moscow')::date BETWEEN $1::date AND $2::date
      ORDER BY t.id LIMIT 10000`, params);

  const [settings, metricDefs] = await Promise.all([loadSettings(), loadMetricDefs()]);
  const metrics = new Map(metricDefs.map(m => [m.id, m]));

  // Варианты фильтров — по всей видимой выборке периода, до фильтров.
  const opt = (m: Map<string, string>): AnaOption[] => [...m].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, 'ru'));
  const rops = new Map<string, string>(), managers = new Map<string, string>(), topics = new Map<string, string>(), kinds = new Map<string, string>();
  for (const x of r.rows) {
    if (x.rop_bitrix_id) rops.set(x.rop_bitrix_id, x.rop_name ?? `#${x.rop_bitrix_id}`);
    managers.set(x.manager_bitrix_id, x.manager_name ?? `#${x.manager_bitrix_id}`);
    const kind = (x.kind ?? 'practice') as TaskerTaskKind;
    kinds.set(kind, TASKER_KIND_LABELS[kind]);
    if (isMeasuredKind(kind)) topics.set(x.metric_id, metrics.get(x.metric_id)?.label ?? x.metric_id);
  }

  const rows = r.rows.filter(x => (!q.ropId || x.rop_bitrix_id === q.ropId)
    && (!q.managerIds.length || q.managerIds.includes(x.manager_bitrix_id))
    && (!q.topicIds.length || q.topicIds.includes(x.metric_id))
    && (!q.kind || (x.kind ?? 'practice') === q.kind));

  const mapped = rows.map(x => mapTask(x, metrics, settings.groupId, null, null));
  const cur = await readCurrent(mapped.filter(t => !t.verdict && isMeasuredKind(t.kind)).map(t => ({ id: t.id, createdAt: t.createdAt })))
    .catch(() => new Map());

  const tasks: AnaTaskInput[] = rows.map((x, i) => {
    const t = mapped[i];
    const closed = t.status === 'done' || t.status === 'measuring' || t.status === 'result';
    const acceptedMono = iso(x.accepted_mono);
    const doneAt = iso(x.done_at);
    // done_at, проставленный самой приёмкой (сдали в Битриксе), — не момент сдачи.
    const doneIsAccept = !!acceptedMono && !!doneAt && Math.abs(Date.parse(doneAt) - Date.parse(acceptedMono)) < 120_000;
    const submitKnown = iso(x.submitted_mono) ?? (doneIsAccept ? null : doneAt);
    const submittedAt = submitKnown ?? doneAt ?? t.closedAt;
    const acceptedAt = t.taskControl && closed && submitKnown ? acceptedMono ?? t.closedAt : null;
    // Возврат в Битриксе в outbox не попадает — +1 за текущий returned_at «в Битриксе» (или без записи outbox вообще).
    const mono = Number(x.returns_mono ?? 0);
    const returns = mono + (x.returned_at && (x.returned_by === 'в Битриксе' || mono === 0) ? 1 : 0);
    const isMetric = isMeasuredKind(t.kind);
    const snapBefore = isMetric ? num(t.snapshot?.value) : null;
    let now: number | null = null;
    let nowSource: AnaTaskInput['nowSource'] = null;
    if (isMetric && t.verdict) {
      nowSource = 'measured';
      now = t.verdict === 'not_enough_data' ? null : t.measuredValue;
    } else if (isMetric) {
      const c = cur.get(t.id);
      if (c) { nowSource = 'current'; now = c.enoughData ? num(c.value) : null; }
    }
    return {
      id: t.id, title: t.title, kind: t.kind, metricId: t.metricId, metricLabel: t.kind === 'deal' ? 'Задача по сделке' : t.kind === 'rop' ? `Задача РОПу${t.metricId !== 'rop' ? ` · ${t.metricLabel}` : ''}` : t.metricLabel,
      format: t.format, higherIsBetter: t.higherIsBetter,
      manager: t.manager, rop: t.rop, director: t.director, creator: t.creator, executor: t.assignee,
      status: t.status, createdAt: t.createdAt, deadline: t.deadline, submittedAt, acceptedAt,
      returns, noReport: !!t.noReport,
      before: snapBefore, now, nowSource, target: isMetric ? t.target : null, verdict: t.verdict,
    };
  });

  const res = computeAnalytics(tasks, Date.now(), q.executorBy);
  return {
    period: { from: q.from, to: q.to },
    executorBy: q.executorBy,
    ...res,
    options: { rops: opt(rops), managers: opt(managers), topics: opt(topics), kinds: opt(kinds) },
  };
}

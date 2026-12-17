// Резюме по менеджеру (собрание 14.12, п.6 — владелец выбрал вариант (b) «автоматическая карточка»).
// Собирается только из готовых данных, без ИИ и платных вызовов:
//   • показатели — те, по которым есть шаблоны Задачника («Шаблоны»), против «Итого» отдела за последний полный
//     месяц — тот же снимок, что в форме постановки (computeSnapshots, кэш по срезу смотрящего);
//   • комментарии тренера — tasker_training_enrollments.trainer_feedback (последние 3);
//   • ошибки в тестах — лучшая попытка последних 3 пройденных тестов (managerTestMistakes);
//   • задачи «Практика»/«Теория» менеджеру — последние 6 с итогом замера.
// ИИ-разбор звонков (features/ai-analysis) — по заказчикам, готового разбора по менеджеру нет: в карточку не берём.
// Права проверяет роут: руководитель своей зоны / админ; сам менеджер — нет (комментарии тренера ему не показываем).
import 'server-only';
import { systemDb } from '@/lib/db/clients';
import { getEmployeeDirectory, resolveEmployeeNames } from '@/lib/org/employeeDirectory';
import type { SessionUser } from '@/lib/auth/session';
import type { SessionScope } from '@/lib/org/sessionScope';
import { loadMetricDefs, mskToday, type TaskerMetricDef } from './config';
import { computeSnapshots, snapshotCacheScope } from './snapshot';
import { inRequestRunner } from './reportRunner';
import { gapOf, lastFullMonth, pickWeak } from '../managerSummaryCore';
import { getTestActor, managerTestMistakes } from '../tests/engine';
import type {
  TaskerManagerSummary, TaskerSummaryFeedback, TaskerSummaryMetric, TaskerSummaryTask, TaskerTaskKind, TaskerVerdict,
} from '../types';

/** Больше — дольше первый прогон (каждый показатель — прогон отчёта на срез, дальше из кэша). */
const MAX_METRICS = 14;
const CONCURRENCY = 3;

async function templateMetrics(): Promise<TaskerMetricDef[]> {
  const [defs, t] = await Promise.all([
    loadMetricDefs(),
    systemDb().query<{ metric_id: string }>(`SELECT DISTINCT metric_id FROM tasker_templates WHERE active`)
      .catch(e => { if (['42P01', '42703'].includes((e as { code?: string })?.code ?? '')) return { rows: [] }; throw e; }),
  ]);
  const withTpl = new Set(t.rows.map(r => r.metric_id));
  return defs.filter(d => d.active && withTpl.has(d.id)).slice(0, MAX_METRICS);
}

async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

async function metricsPart(session: SessionUser, scope: SessionScope, managerId: string, period: { from: string; to: string }) {
  const defs = await templateMetrics();
  const cacheScope = snapshotCacheScope(scope.kind, session.id);
  const failed: string[] = [];
  let deptName: string | null = null;
  const rows = (await pool(defs, CONCURRENCY, async (m): Promise<TaskerSummaryMetric | null> => {
    try {
      const s = (await computeSnapshots(inRequestRunner, [managerId], m, period, { withOwnAvg: false, cacheScope }))[managerId];
      if (!s) return null;
      deptName ??= s.deptName;
      const g = gapOf(s.value, s.deptAvg, m.format, m.higherIsBetter);
      return {
        metricId: m.id, label: m.label, format: m.format, higherIsBetter: m.higherIsBetter,
        value: s.value, deptAvg: s.deptAvg, gap: g.gap, gapUnit: g.unit, enoughData: s.enoughData,
      };
    } catch (e) {
      console.warn(`[tasker] резюме: показатель ${m.id} не посчитан:`, e instanceof Error ? e.message : e);
      failed.push(m.label);
      return null;
    }
  })).filter((x): x is TaskerSummaryMetric => !!x);
  const comparable = rows.filter(r => r.enoughData && r.gap !== null);
  const weak = pickWeak(rows);
  return { weak, compared: comparable.length, okCount: comparable.filter(r => (r.gap ?? 0) >= 0).length, failed, deptName };
}

async function feedbackPart(managerId: string): Promise<TaskerSummaryFeedback[]> {
  const r = await systemDb().query<{ event_id: string; title: string; start_at: Date; trainer: string | null; f: string; task_id: string | null }>(
    `SELECT x.event_id, e.title, e.start_at, e.trainer_bitrix_user_id AS trainer, x.trainer_feedback AS f, x.tasker_task_id AS task_id
       FROM tasker_training_enrollments x JOIN tasker_training_events e ON e.id = x.event_id
      WHERE x.manager_bitrix_user_id = $1 AND x.trainer_feedback IS NOT NULL AND btrim(x.trainer_feedback) <> ''
      ORDER BY COALESCE(x.feedback_at, e.start_at) DESC LIMIT 3`, [managerId],
  ).catch(e => { if (['42P01', '42703'].includes((e as { code?: string })?.code ?? '')) return { rows: [] }; throw e; });
  const names = await resolveEmployeeNames(r.rows.map(x => Number(x.trainer)).filter(n => Number.isFinite(n) && n > 0));
  return r.rows.map(x => ({
    eventId: Number(x.event_id), title: x.title, at: x.start_at.toISOString(),
    trainer: x.trainer ? names.get(Number(x.trainer)) ?? null : null, text: x.f, taskerTaskId: x.task_id ? Number(x.task_id) : null,
  }));
}

async function tasksPart(managerId: string, labels: Map<string, TaskerMetricDef>): Promise<TaskerSummaryTask[]> {
  const r = await systemDb().query<{
    id: string; kind: TaskerTaskKind | null; metric_id: string; created_at: Date; control_date: string; creator_name: string | null;
    before: string | null; target: string | null; measured_value: string | null; verdict: TaskerVerdict | null; bitrix_status: number | null;
  }>(
    `SELECT t.id, t.kind, t.metric_id, t.created_at, t.control_date::text AS control_date, t.creator_name,
            t.snapshot ->> 'value' AS before, t.target, t.measured_value, t.verdict, t.bitrix_status
       FROM tasker_tasks t
      WHERE t.manager_bitrix_id = $1 AND t.cancelled_at IS NULL AND COALESCE(t.kind, 'practice') NOT IN ('deal', 'rop')
      ORDER BY t.created_at DESC LIMIT 6`, [managerId]);
  const num = (v: string | null) => (v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  return r.rows.map(x => {
    const m = labels.get(x.metric_id);
    return {
      id: Number(x.id), kind: x.kind ?? 'practice', metricLabel: m?.label ?? x.metric_id, format: m?.format ?? 'number',
      createdAt: x.created_at.toISOString(), controlDate: x.control_date, creatorName: x.creator_name,
      before: num(x.before), target: num(x.target), measured: num(x.measured_value), verdict: x.verdict,
      open: !x.verdict && ![5, 7].includes(Number(x.bitrix_status ?? 2)),
    };
  });
}

export async function managerSummary(session: SessionUser, scope: SessionScope, managerId: string): Promise<TaskerManagerSummary> {
  const period = lastFullMonth(mskToday());
  const [metrics, feedback, tests, defs, dir] = await Promise.all([
    metricsPart(session, scope, managerId, period),
    feedbackPart(managerId),
    getTestActor(session).then(a => managerTestMistakes(a, managerId)).catch(e => {
      console.warn('[tasker] резюме: тесты не прочитаны:', e instanceof Error ? e.message : e);
      return [];
    }),
    loadMetricDefs(),
    getEmployeeDirectory(),
  ]);
  const tasks = await tasksPart(managerId, new Map(defs.map(d => [d.id, d])));
  const e = dir.get(Number(managerId));
  return {
    manager: { id: Number(managerId), name: e?.name ?? `Сотрудник #${managerId}`, deptName: metrics.deptName ?? e?.departmentName ?? null },
    period, weak: metrics.weak, compared: metrics.compared, okCount: metrics.okCount, failed: metrics.failed,
    feedback, tests, tasks,
  };
}

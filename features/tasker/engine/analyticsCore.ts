// Аналитика Задачника — чистый расчёт по уже нормализованным задачам (без БД; проверяет scripts/assert-tasker-analytics.ts).
// Загрузка и нормализация — engine/analytics.ts. Новых метрик здесь нет: «при постановке» — снимок задачи (snapshot),
// «сейчас» — итог автозамера (measured_value) или прогретое «текущее» карточки (warm.ts), цель — target задачи;
// «выросло / не изменилось» — тот же порог шума 2 %, что у автозамера (measure.ts verdictOf), «цель достигнута» — то же
// правило планки.
import type {
  AnaCreatorBucket, AnaCreatorRow, AnaEffect, AnaEffectBucket, AnaEffectRow, AnaExecutorBucket, AnaExecutorBy, AnaExecutorRow,
  AnaPerson, AnaTaskBrief, AnaTaskInput,
} from '../analyticsTypes';
import { TASKER_KIND_LABELS } from '../types';

/** Как measure.ts NOISE_REL: изменение меньше 2 % от исходного — «без изменений». */
const NOISE_REL = 0.02;

const DONE = new Set(['done', 'measuring', 'result']);
export const isDone = (t: Pick<AnaTaskInput, 'status'>) => DONE.has(t.status);

/** Вырос / не изменился / упал показатель задачи (в сторону «лучше» метрики). */
export function effectOf(t: Pick<AnaTaskInput, 'before' | 'now' | 'higherIsBetter'>): AnaEffect {
  if (t.before === null || t.now === null || !Number.isFinite(t.before) || !Number.isFinite(t.now)) return 'nodata';
  const delta = t.higherIsBetter ? t.now - t.before : t.before - t.now;
  const noise = Math.max(Math.abs(t.before) * NOISE_REL, 1e-9);
  if (delta > noise) return 'up';
  if (delta < -noise) return 'down';
  return 'same';
}

/** Цель достигнута: у замеренной — вердикт автозамера; у открытой — то же правило планки, что verdictOf (measure.ts):
 *  цель хуже исходного значения не засчитывается удержанием — планка тогда исходное значение. null — цели или данных нет. */
export function goalReachedOf(t: Pick<AnaTaskInput, 'before' | 'now' | 'target' | 'higherIsBetter' | 'nowSource' | 'verdict'>): boolean | null {
  if (t.target === null || t.now === null) return null;
  if (t.nowSource === 'measured' && t.verdict && t.verdict !== 'not_enough_data') return t.verdict === 'achieved';
  const better = (a: number, b: number) => (t.higherIsBetter ? a >= b : a <= b);
  const bar = t.before !== null && better(t.before, t.target) && t.before !== t.target ? t.before : t.target;
  return better(t.now, bar);
}

/** Момент, с которым сравнивается срок: сдал исполнитель; ещё не сдал — сейчас. */
function effectiveDoneMs(t: AnaTaskInput, nowMs: number): number {
  if (t.submittedAt && (isDone(t) || t.status === 'review')) return Date.parse(t.submittedAt);
  return nowMs;
}
/** Выполнено в срок: закрыта и сдана не позже (текущего) срока. */
export const onTimeOf = (t: AnaTaskInput, nowMs: number) => isDone(t) && effectiveDoneMs(t, nowMs) <= Date.parse(t.deadline);
/** Просрочено: сдана после срока, или не сдана, а срок прошёл. Сданная вовремя и ждущая приёмки — не просрочка. */
export const overdueOf = (t: AnaTaskInput, nowMs: number) => effectiveDoneMs(t, nowMs) > Date.parse(t.deadline);

const ids0 = <K extends string>(keys: readonly K[]) => Object.fromEntries(keys.map(k => [k, [] as number[]])) as Record<K, number[]>;
const CREATOR_KEYS = ['created', 'done', 'onTime', 'overdue', 'returned', 'accepted'] as const;
const EXEC_KEYS = ['received', 'done', 'onTime', 'overdue', 'returned', 'noReport', 'open'] as const;
const EFFECT_KEYS = ['tasks', 'up', 'same', 'down', 'nodata', 'goal', 'goalMissed'] as const;

function emptyEffect(key: string, label: string): AnaEffectRow {
  return { key, label, tasks: 0, up: 0, same: 0, down: 0, nodata: 0, goal: 0, goalMissed: 0, measured: 0, ids: ids0<AnaEffectBucket>(EFFECT_KEYS) };
}
function addEffect(row: AnaEffectRow, t: AnaTaskInput): void {
  const push = (k: AnaEffectBucket) => { row[k]++; row.ids[k].push(t.id); };
  push('tasks');
  push(effectOf(t));
  if (t.nowSource === 'measured') row.measured++;
  const g = goalReachedOf(t);
  if (g === true) push('goal');
  else if (g === false) push('goalMissed');
}

/** Задача «на показатель» — практика и теория (у задачи по сделке своя автопроверка сделки, у «Задачи РОПу» замера нет). */
export const isMetricTask = (t: Pick<AnaTaskInput, 'kind'>) => t.kind !== 'deal' && t.kind !== 'rop';

export function briefOf(t: AnaTaskInput): AnaTaskBrief {
  return {
    id: t.id, title: t.title, kind: t.kind, metricLabel: t.metricLabel, format: t.format,
    manager: t.manager, creator: t.creator, executor: t.executor, status: t.status, createdAt: t.createdAt, deadline: t.deadline,
    submittedAt: t.submittedAt, before: t.before, now: t.now, nowSource: t.nowSource, target: t.target,
    effect: isMetricTask(t) ? effectOf(t) : null,
  };
}

const byName = (a: { person: AnaPerson }, b: { person: AnaPerson }) => a.person.name.localeCompare(b.person.name, 'ru');

export function computeAnalytics(tasks: AnaTaskInput[], nowMs: number, executorBy: AnaExecutorBy) {
  const creators = new Map<number, AnaCreatorRow & { roles: Record<'rop' | 'director' | 'other', number>; acceptMs: number }>();
  const executors = new Map<number, AnaExecutorRow>();
  const total = { created: 0, done: 0, onTime: 0, overdue: 0, returned: 0, noReport: 0, open: 0, accepted: 0, acceptMs: 0 };
  const effTotal = emptyEffect('all', 'Все');
  const byManager = new Map<number, AnaEffectRow>();
  const byTopic = new Map<string, AnaEffectRow>();
  const byKind = new Map<string, AnaEffectRow>();

  for (const t of tasks) {
    const done = isDone(t);
    const onTime = onTimeOf(t, nowMs);
    const overdue = overdueOf(t, nowMs);
    const returned = t.returns > 0;
    const acceptMs = t.acceptedAt && t.submittedAt ? Date.parse(t.acceptedAt) - Date.parse(t.submittedAt) : null;
    const accepted = acceptMs !== null && acceptMs >= 0 && done;

    // ── постановщики
    const cKey = t.creator.id;
    let c = creators.get(cKey);
    if (!c) {
      c = { person: t.creator, role: 'other', created: 0, done: 0, onTime: 0, overdue: 0, returned: 0, returns: 0, accepted: 0,
        avgAcceptHours: null, ids: ids0<AnaCreatorBucket>(CREATOR_KEYS), roles: { rop: 0, director: 0, other: 0 }, acceptMs: 0 };
      creators.set(cKey, c);
    }
    c.roles[t.rop?.id === t.creator.id ? 'rop' : t.director?.id === t.creator.id ? 'director' : 'other']++;
    const cp = (k: AnaCreatorBucket) => { c![k]++; c!.ids[k].push(t.id); };
    cp('created');
    if (done) cp('done');
    if (onTime) cp('onTime');
    if (overdue) cp('overdue');
    if (returned) { cp('returned'); c.returns += t.returns; }
    if (accepted) { cp('accepted'); c.acceptMs += acceptMs!; }

    // ── исполнители / менеджеры
    const who = executorBy === 'executor' ? t.executor ?? t.manager : t.manager;
    let e = executors.get(who.id);
    if (!e) { e = { person: who, received: 0, done: 0, onTime: 0, overdue: 0, returned: 0, noReport: 0, open: 0, ids: ids0<AnaExecutorBucket>(EXEC_KEYS) }; executors.set(who.id, e); }
    const ep = (k: AnaExecutorBucket) => { e![k]++; e!.ids[k].push(t.id); };
    ep('received');
    if (done) ep('done'); else ep('open');
    if (onTime) ep('onTime');
    if (overdue) ep('overdue');
    if (returned) ep('returned');
    if (t.noReport) ep('noReport');

    total.created++;
    if (done) total.done++; else total.open++;
    if (onTime) total.onTime++;
    if (overdue) total.overdue++;
    if (returned) total.returned++;
    if (t.noReport) total.noReport++;
    if (accepted) { total.accepted++; total.acceptMs += acceptMs!; }

    // ── эффект
    if (isMetricTask(t)) {
      addEffect(effTotal, t);
      const m = byManager.get(t.manager.id) ?? emptyEffect(String(t.manager.id), t.manager.name);
      byManager.set(t.manager.id, m); addEffect(m, t);
      const tp = byTopic.get(t.metricId) ?? emptyEffect(t.metricId, t.metricLabel);
      byTopic.set(t.metricId, tp); addEffect(tp, t);
      const k = byKind.get(t.kind) ?? emptyEffect(t.kind, TASKER_KIND_LABELS[t.kind]);
      byKind.set(t.kind, k); addEffect(k, t);
    }
  }

  const hours = (ms: number, n: number) => (n ? Math.round((ms / n / 3_600_000) * 10) / 10 : null);
  const creatorRows: AnaCreatorRow[] = [...creators.values()].map(({ roles, acceptMs, ...c }) => ({
    ...c,
    role: (['rop', 'director', 'other'] as const).reduce((a, r) => (roles[r] > roles[a] ? r : a), 'other' as 'rop' | 'director' | 'other'),
    avgAcceptHours: hours(acceptMs, c.accepted),
  }));
  const effSort = (a: AnaEffectRow, b: AnaEffectRow) => b.tasks - a.tasks || a.label.localeCompare(b.label, 'ru');
  return {
    totals: {
      created: total.created, done: total.done, onTime: total.onTime, overdue: total.overdue, returned: total.returned,
      noReport: total.noReport, open: total.open, accepted: total.accepted, avgAcceptHours: hours(total.acceptMs, total.accepted),
      effect: effTotal,
    },
    creators: creatorRows.sort((a, b) => b.created - a.created || byName(a, b)),
    executors: [...executors.values()].sort((a, b) => b.received - a.received || byName(a, b)),
    effect: {
      byManager: [...byManager.values()].sort(effSort),
      byTopic: [...byTopic.values()].sort(effSort),
      byKind: [...byKind.values()].sort(effSort),
    },
    tasks: Object.fromEntries(tasks.map(t => [String(t.id), briefOf(t)])),
  };
}

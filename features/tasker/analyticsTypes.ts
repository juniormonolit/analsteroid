// Вкладка «Аналитика» Задачника (ТЗ 2026-12-08_unify-kanbans.md, «Решения владельца» п.2: «кто сколько поставил
// задач, выполнил и какие показатели у кого выросли или не выросли»). Контракт GET /api/tasker/analytics.
// Чистые типы — импортируются и сервером (engine/analytics*.ts), и клиентом (ui/analytics).
import type { TaskerMetric, TaskerStatus, TaskerTaskKind, TaskerVerdict } from './types';

export interface AnaPerson { id: number; name: string }

/** Задача в списке «клик по числу». */
export interface AnaTaskBrief {
  id: number;
  title: string;
  kind: TaskerTaskKind;
  metricLabel: string;
  format: TaskerMetric['format'];
  manager: AnaPerson;
  creator: AnaPerson;
  executor: AnaPerson | null;
  status: TaskerStatus;
  createdAt: string;
  deadline: string;
  /** Сдал исполнитель (ISO) — для «в срок». */
  submittedAt: string | null;
  /** Показатель при постановке / сейчас / цель (null — нет данных). Только у задач на показатель. */
  before: number | null;
  now: number | null;
  nowSource: 'measured' | 'current' | null;
  target: number | null;
  effect: AnaEffect | null;
}

/** Эффект одной задачи на показатель. nodata — нет значения при постановке или сейчас (не ноль!). */
export type AnaEffect = 'up' | 'same' | 'down' | 'nodata';

export type AnaCreatorBucket = 'created' | 'done' | 'onTime' | 'overdue' | 'returned' | 'accepted';
export type AnaExecutorBucket = 'received' | 'done' | 'onTime' | 'overdue' | 'returned' | 'noReport' | 'open';
export type AnaEffectBucket = 'tasks' | 'up' | 'same' | 'down' | 'nodata' | 'goal' | 'goalMissed';

export interface AnaCreatorRow {
  person: AnaPerson;
  /** Кем чаще всего выступал в своих задачах: РОП менеджера / директор / другой постановщик (тренер и т.п.). */
  role: 'rop' | 'director' | 'other';
  created: number;
  done: number;
  onTime: number;
  overdue: number;
  returned: number;
  /** Сколько раз возвращал (одна задача — несколько возвратов). */
  returns: number;
  /** Приёмок с известным временем сдачи (знаменатель среднего). */
  accepted: number;
  /** Среднее «сдано → принято», часы; null — приёмок с известным временем нет. */
  avgAcceptHours: number | null;
  ids: Record<AnaCreatorBucket, number[]>;
}

export interface AnaExecutorRow {
  person: AnaPerson;
  received: number;
  done: number;
  onTime: number;
  overdue: number;
  returned: number;
  /** Закрыто без отчёта «Что сделано» (как красная метка карточки; задачи по сделке не считаются). */
  noReport: number;
  open: number;
  ids: Record<AnaExecutorBucket, number[]>;
}

export interface AnaEffectRow {
  key: string;
  label: string;
  /** Задач на показатель (теория/практика). */
  tasks: number;
  up: number;
  same: number;
  down: number;
  /** Нет данных при постановке или сейчас (включая «ещё не посчитано»). */
  nodata: number;
  /** С целью и с данными: достигнута / нет. */
  goal: number;
  goalMissed: number;
  /** Из них итог по автозамеру (контрольная дата прошла) — остальное «сейчас», предварительно. */
  measured: number;
  ids: Record<AnaEffectBucket, number[]>;
}

export interface AnaOption { value: string; label: string }

export type AnaExecutorBy = 'manager' | 'executor';

export interface TaskerAnalyticsResponse {
  period: { from: string; to: string };
  /** По кому строки второй таблицы: менеджер (о ком задача) или исполнитель (кто делает). */
  executorBy: AnaExecutorBy;
  totals: {
    created: number; done: number; onTime: number; overdue: number; returned: number; noReport: number; open: number;
    avgAcceptHours: number | null; accepted: number;
    effect: AnaEffectRow;
  };
  creators: AnaCreatorRow[];
  executors: AnaExecutorRow[];
  effect: { byManager: AnaEffectRow[]; byTopic: AnaEffectRow[]; byKind: AnaEffectRow[] };
  /** Краткие карточки всех задач выборки — по id из ids. */
  tasks: Record<string, AnaTaskBrief>;
  /** Варианты фильтров — по задачам периода в видимой зоне, без учёта самих фильтров. */
  options: { rops: AnaOption[]; managers: AnaOption[]; topics: AnaOption[]; kinds: AnaOption[] };
}

/** Нормализованная задача — вход чистого расчёта (engine/analyticsCore.ts). */
export interface AnaTaskInput {
  id: number;
  title: string;
  kind: TaskerTaskKind;
  metricId: string;
  metricLabel: string;
  format: TaskerMetric['format'];
  higherIsBetter: boolean;
  manager: AnaPerson;
  rop: AnaPerson | null;
  director: AnaPerson | null;
  creator: AnaPerson;
  executor: AnaPerson | null;
  status: TaskerStatus;
  createdAt: string;
  deadline: string;
  submittedAt: string | null;
  /** Принято постановщиком (задача с контролем). */
  acceptedAt: string | null;
  returns: number;
  noReport: boolean;
  before: number | null;
  now: number | null;
  nowSource: 'measured' | 'current' | null;
  target: number | null;
  verdict: TaskerVerdict | null;
}

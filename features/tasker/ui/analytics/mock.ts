// Моковые данные вкладки «Аналитика» Задачника — только для dev (?mock=1). Генерирует задачи по контракту
// AnaTaskInput и прогоняет тот же чистый расчёт, что сервер (engine/analyticsCore.ts) — экран видит настоящую форму ответа.
import type { AnaExecutorBy, AnaOption, AnaPerson, AnaTaskInput, TaskerAnalyticsResponse } from '../../analyticsTypes';
import type { TaskerStatus, TaskerTaskKind, TaskerVerdict } from '../../types';
import { TASKER_KIND_LABELS } from '../../types';
import { computeAnalytics } from '../../engine/analyticsCore';

const P = (id: number, name: string): AnaPerson => ({ id, name });
const ROPS = [P(501, 'Смирнова Анна Викторовна'), P(502, 'Кузнецов Олег Петрович')];
const DIRECTOR = P(400, 'Осипов Игорь Владимирович');
const TRAINER = P(610, 'Гладкова Ирина Сергеевна');
const MANAGERS = [
  P(1101, 'Иванов Сергей Андреевич'), P(1102, 'Петрова Мария Олеговна'), P(1103, 'Сидоров Алексей Игоревич'),
  P(1104, 'Морозова Елена Сергеевна'), P(1105, 'Волков Дмитрий Николаевич'), P(1106, 'Лебедева Ольга Юрьевна'),
  P(1107, 'Новикова Дарья Алексеевна'),
];
const METRICS = [
  { id: 'cr_deal_sale', label: 'CR Сделка → Продажа (перв.)', format: 'percent' as const, hib: true, base: 18 },
  { id: 'avg_check_calc', label: 'Ср. чек (все)', format: 'money' as const, hib: true, base: 64000 },
  { id: 'calls_out', label: 'Исходящие звонки', format: 'number' as const, hib: true, base: 140 },
  { id: 'lost_share', label: 'Доля проваленных', format: 'percent' as const, hib: false, base: 32 },
];
const STATUSES: TaskerStatus[] = ['new', 'in_progress', 'review', 'done', 'measuring', 'result', 'result', 'done', 'in_progress', 'result'];

/** Детерминированный «случай» — экран одинаков при каждом рендере. */
const rnd = (i: number, k: number) => { const x = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453; return x - Math.floor(x); };

export function mockTaskerAnalytics(q: {
  from: string; to: string; rop: string; managers: string[]; topics: string[]; kind: string; by: AnaExecutorBy;
}): TaskerAnalyticsResponse {
  const fromMs = Date.parse(`${q.from}T09:00:00+03:00`);
  const toMs = Math.min(Date.parse(`${q.to}T18:00:00+03:00`), Date.now());
  const span = Math.max(toMs - fromMs, 86_400_000);
  const all: AnaTaskInput[] = [];
  for (let i = 0; i < 90; i++) {
    const man = MANAGERS[i % MANAGERS.length];
    const rop = ROPS[man.id % 2];
    const kind: TaskerTaskKind = i % 7 === 0 ? 'deal' : i % 3 === 0 ? 'theory' : 'practice';
    const m = METRICS[i % METRICS.length];
    const creator = kind === 'theory' ? (i % 2 ? TRAINER : DIRECTOR) : i % 5 === 0 ? DIRECTOR : rop;
    const executor = kind === 'deal' ? man : kind === 'theory' ? TRAINER : rop;
    const created = fromMs + rnd(i, 1) * span * 0.9;
    const deadline = created + (2 + Math.floor(rnd(i, 2) * 6)) * 86_400_000;
    const status = STATUSES[i % STATUSES.length];
    const done = status === 'done' || status === 'measuring' || status === 'result';
    const submitted = done || status === 'review' ? created + (deadline - created) * (0.4 + rnd(i, 3) * 0.9) : null;
    const accepted = done && submitted && kind !== 'theory' ? submitted + (1 + rnd(i, 4) * 40) * 3_600_000 : null;
    const before = i % 11 === 5 ? null : Math.round(m.base * (0.7 + rnd(i, 5) * 0.3) * 10) / 10;
    const drift = (rnd(i, 6) - 0.35) * 0.3;
    const measured = status === 'result';
    const nowV = before === null || i % 13 === 7 ? null : Math.round(before * (1 + (m.hib ? drift : -drift)) * 10) / 10;
    const target = before === null ? null : Math.round(m.base * 10) / 10;
    const verdict: TaskerVerdict | null = measured && kind !== 'deal'
      ? (nowV === null ? 'not_enough_data' : target !== null && (m.hib ? nowV >= target : nowV <= target) ? 'achieved' : (m.hib ? nowV > before! * 1.02 : nowV < before! * 0.98) ? 'improved' : 'no_change')
      : null;
    all.push({
      id: 8000 + i,
      title: kind === 'deal' ? `Дожать сделку #${40000 + i}` : `Подтянуть «${m.label}» до среднего отдела`,
      kind, metricId: kind === 'deal' ? 'deal' : m.id, metricLabel: kind === 'deal' ? 'Задача по сделке' : m.label,
      format: m.format, higherIsBetter: m.hib,
      manager: man, rop, director: DIRECTOR, creator, executor,
      status, createdAt: new Date(created).toISOString(), deadline: new Date(deadline).toISOString(),
      submittedAt: submitted ? new Date(submitted).toISOString() : null,
      acceptedAt: accepted ? new Date(accepted).toISOString() : null,
      returns: i % 6 === 2 ? 1 + (i % 4 === 2 ? 1 : 0) : 0,
      noReport: done && kind !== 'deal' && i % 9 === 4,
      before: kind === 'deal' ? null : before,
      now: kind === 'deal' ? null : nowV,
      nowSource: kind === 'deal' ? null : measured ? 'measured' : i % 13 === 7 ? null : 'current',
      target: kind === 'deal' ? null : target,
      verdict,
    });
  }
  const opt = (list: [string, string][]): AnaOption[] => list.map(([value, label]) => ({ value, label }));
  const tasks = all.filter(t => (!q.rop || String(t.rop?.id) === q.rop)
    && (!q.managers.length || q.managers.includes(String(t.manager.id)))
    && (!q.topics.length || q.topics.includes(t.metricId))
    && (!q.kind || t.kind === q.kind));
  return {
    period: { from: q.from, to: q.to },
    executorBy: q.by,
    ...computeAnalytics(tasks, Date.now(), q.by),
    options: {
      rops: opt(ROPS.map(r => [String(r.id), r.name])),
      managers: opt(MANAGERS.map(r => [String(r.id), r.name])),
      topics: opt(METRICS.map(m => [m.id, m.label])),
      kinds: opt((['practice', 'theory', 'deal'] as const).map(k => [k, TASKER_KIND_LABELS[k]])),
    },
  };
}

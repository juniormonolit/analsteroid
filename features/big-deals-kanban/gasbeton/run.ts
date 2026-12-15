// Один проход «Большого чека по газобетону», схема v2 (15.12):
//   шаг 1 — новые задачи БЧ → отбор → задача менеджеру «Укажите адрес объекта» (одна на задачу БЧ) → сообщение менеджеру;
//   шаг 2 — менеджер закрыл её с адресом → задача отделу «Газобетон» (одна на задачу БЧ) → сообщение исполнителю.
// Все внешние шаги — через deps (настоящие — job.ts, в тесте — моки): тест проверяет отбор, дубли и сроки без БД и Битрикса.
import {
  addressMarker, addWorkHours, decideGasbeton, gasbetonDeadline, gasbetonMarker,
  type GasbetonCandidate, type GasbetonFacts, type GasbetonSettings,
} from './rules';

type NotifyState = 'sent' | 'disabled' | 'failed';

/** Отметка в big_gasbeton_marks (одна строка на задачу БЧ — PK big_task_id). */
export interface GasbetonMark {
  bigTaskId: number;
  /** 'v1' — задача отделу сразу (14.12, до выкатки v2): такие отметки не трогаем. */
  scheme: 'v1' | 'v2';
  /** Задача менеджеру «Укажите адрес объекта» (v2). */
  managerTaskId: number | null;
  managerNotify: NotifyState | null;
  /** Адрес объекта от менеджера (закрыл задачу с адресом). */
  address: string | null;
  /** Задача отделу «Газобетон». */
  taskerTaskId: number | null;
  /** null — сообщение исполнителю ещё не уходило; 'disabled' (функция бота выключена) — не повторяем; 'failed' — повторим. */
  notify: NotifyState | null;
}

export interface GasbetonPerson { id: string; name: string }

export interface GasbetonPrepared extends GasbetonCandidate {
  /** null — сделки ещё нет в sa.deals, текст собрать не из чего. */
  facts: GasbetonFacts | null;
  /** Менеджер сделки (sa.deals.current_manager_id; нет — ответственный задачи БЧ). */
  manager: GasbetonPerson | null;
  /** Снимок сделки для tasker_tasks.deal_snapshot (TaskerDealSnapshot). */
  dealSnapshot?: unknown;
}

/** Задача БЧ, по которой менеджер дал адрес, а задачи отделу (или сообщения) ещё нет. */
export interface GasbetonAddressed { bigTaskId: number; dealId: number; amount: number | null; address: string; taskerTaskId: number | null; notify: NotifyState | null }

export interface GasbetonDeps {
  now(): Date;
  /** Задачи БЧ, созданные не раньше `sinceIso`, с суммой, группой, менеджером и фактами для текста. */
  candidates(sinceIso: string): Promise<GasbetonPrepared[]>;
  marks(bigTaskIds: number[]): Promise<Map<number, GasbetonMark>>;
  /** Отметить задачу БЧ (INSERT … ON CONFLICT DO NOTHING, scheme 'v2'). */
  claim(c: GasbetonPrepared): Promise<void>;
  /** Задача менеджеру (идемпотентно по маркеру) + её id в отметку. */
  createManagerTask(input: { candidate: GasbetonPrepared; facts: GasbetonFacts; manager: GasbetonPerson; deadlineIso: string; marker: string }): Promise<number>;
  notifyManager(managerId: string, facts: GasbetonFacts, managerTaskId: number, deadlineIso: string): Promise<NotifyState>;
  setManagerNotify(bigTaskId: number, state: NotifyState): Promise<void>;
  /** Шаг 2: отметки v2 с адресом, где нет задачи отделу или сообщение не дошло. */
  addressed(): Promise<GasbetonAddressed[]>;
  /** Факты для текста задачи отделу (сделка, клиент, менеджер, товары) — сделка могла уйти из окна кандидатов. */
  factsFor(a: GasbetonAddressed): Promise<{ facts: GasbetonFacts; dealSnapshot?: unknown } | null>;
  /** Задача отделу (идемпотентно по маркеру) + её id в отметку. */
  createTask(input: { bigTaskId: number; dealId: number; facts: GasbetonFacts; dealSnapshot?: unknown; executor: GasbetonPerson; deadlineIso: string; marker: string }): Promise<number>;
  executor(): Promise<GasbetonPerson | null>;
  notify(executorId: string, facts: GasbetonFacts, taskerTaskId: number): Promise<NotifyState>;
  setNotify(bigTaskId: number, state: NotifyState): Promise<void>;
}

export interface GasbetonRunResult {
  /** Задач менеджерам (шаг 1). */
  managerTasks: number;
  managerNotified: number;
  /** Задач отделу (шаг 2). */
  created: number;
  notified: number;
  waiting: number;
  skipped: number;
  errors: string[];
}

/** Окно «новых»: задачи БЧ, созданные за последние 2 суток (и не раньше отсечки v2Since). */
export const LOOKBACK_MS = 48 * 3600_000;

const needs = (s: NotifyState | null) => !s || s === 'failed';

export async function runGasbeton(settings: GasbetonSettings, deps: GasbetonDeps): Promise<GasbetonRunResult> {
  const res: GasbetonRunResult = { managerTasks: 0, managerNotified: 0, created: 0, notified: 0, waiting: 0, skipped: 0, errors: [] };
  if (!settings.enabled || !settings.v2Since) return res;
  const now = deps.now();

  // ── шаг 1: задача менеджеру ──
  const from = new Date(Math.max(Date.parse(settings.v2Since), now.getTime() - LOOKBACK_MS)).toISOString();
  const list = await deps.candidates(from);
  const marks = list.length ? await deps.marks(list.map(c => c.bigTaskId)) : new Map<number, GasbetonMark>();
  for (const c of list) {
    const mark = marks.get(c.bigTaskId) ?? null;
    if (mark?.scheme === 'v1') continue; // старая схема — не трогаем
    if (!mark) {
      const d = decideGasbeton(c, settings);
      if (d === 'wait') { res.waiting++; continue; }
      if (d === 'skip') { res.skipped++; continue; }
    } else if (mark.managerTaskId && !needs(mark.managerNotify)) continue;
    if (!c.facts) { res.waiting++; continue; }
    if (!c.manager) { res.errors.push(`задача БЧ #${c.bigTaskId}: у сделки нет менеджера`); continue; }
    try {
      const deadlineIso = addWorkHours(now, settings.managerHours, settings.workFrom, settings.workTo);
      let taskId = mark?.managerTaskId ?? null;
      if (!taskId) {
        if (!mark) await deps.claim(c);
        taskId = await deps.createManagerTask({ candidate: c, facts: c.facts, manager: c.manager, deadlineIso, marker: addressMarker(c.bigTaskId) });
        res.managerTasks++;
      }
      if (needs(mark?.managerNotify ?? null)) {
        const st = await deps.notifyManager(c.manager.id, c.facts, taskId, deadlineIso);
        await deps.setManagerNotify(c.bigTaskId, st);
        if (st === 'sent') res.managerNotified++;
      }
    } catch (e) {
      res.errors.push(`задача БЧ #${c.bigTaskId} (менеджеру): ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ── шаг 2: адрес получен → задача отделу ──
  const ready = await deps.addressed();
  let executor: GasbetonPerson | null | undefined;
  for (const a of ready) {
    try {
      const got = await deps.factsFor(a);
      if (!got) { res.waiting++; continue; }
      const facts = { ...got.facts, address: a.address };
      if (executor === undefined) executor = await deps.executor();
      if (!executor) { res.errors.push(`исполнитель «${settings.executorName}» не найден в оргструктуре — задайте executor_id`); break; }
      let taskerId = a.taskerTaskId;
      if (!taskerId) {
        taskerId = await deps.createTask({
          bigTaskId: a.bigTaskId, dealId: a.dealId, facts, dealSnapshot: got.dealSnapshot, executor,
          deadlineIso: gasbetonDeadline(now, settings.deadlineTime), marker: gasbetonMarker(a.bigTaskId),
        });
        res.created++;
      }
      if (needs(a.notify)) {
        const st = await deps.notify(executor.id, facts, taskerId);
        await deps.setNotify(a.bigTaskId, st);
        if (st === 'sent') res.notified++;
      }
    } catch (e) {
      res.errors.push(`задача БЧ #${a.bigTaskId} (отделу): ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return res;
}

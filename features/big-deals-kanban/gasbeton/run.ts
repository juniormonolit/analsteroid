// Один проход «Большого чека по газобетону»: кандидаты → отбор → задача Задачника (одна на задачу БЧ) → сообщение.
// Все внешние шаги — через deps (настоящие — job.ts, в тесте — моки): так тест проверяет отбор, дубли и срок без БД и Битрикса.
import { decideGasbeton, gasbetonDeadline, gasbetonMarker, type GasbetonCandidate, type GasbetonFacts, type GasbetonSettings } from './rules';

/** Отметка в big_gasbeton_marks (одна строка на задачу БЧ — PK big_task_id). */
export interface GasbetonMark {
  bigTaskId: number;
  taskerTaskId: number | null;
  /** null — сообщение ещё не уходило; 'sent' | 'disabled' (функция бота выключена — не повторяем) | 'failed' (повторим). */
  notify: 'sent' | 'disabled' | 'failed' | null;
}

export interface GasbetonPrepared extends GasbetonCandidate {
  /** null — сделки ещё нет в sa.deals, текст собрать не из чего. */
  facts: GasbetonFacts | null;
  /** Снимок сделки для tasker_tasks.deal_snapshot (TaskerDealSnapshot) — к сроку по нему автопроверка сделки. */
  dealSnapshot?: unknown;
}

export interface GasbetonDeps {
  now(): Date;
  /** Задачи БЧ, созданные не раньше `sinceIso`, с суммой, группой и фактами для текста. */
  candidates(sinceIso: string): Promise<GasbetonPrepared[]>;
  marks(bigTaskIds: number[]): Promise<Map<number, GasbetonMark>>;
  /** Отметить задачу БЧ (INSERT … ON CONFLICT DO NOTHING). */
  claim(c: GasbetonPrepared): Promise<void>;
  /** Создать задачу Задачника (идемпотентно по маркеру) и записать её id в отметку. Возвращает id. */
  createTask(input: { candidate: GasbetonPrepared; facts: GasbetonFacts; executor: { id: string; name: string }; deadlineIso: string; marker: string }): Promise<number>;
  executor(): Promise<{ id: string; name: string } | null>;
  notify(executorId: string, facts: GasbetonFacts, taskerTaskId: number): Promise<'sent' | 'disabled' | 'failed'>;
  setNotify(bigTaskId: number, state: 'sent' | 'disabled' | 'failed'): Promise<void>;
}

export interface GasbetonRunResult { created: number; notified: number; waiting: number; skipped: number; errors: string[] }

/** Окно «новых»: смотрим задачи БЧ, созданные за последние 2 суток (и не раньше отсечки since). */
export const LOOKBACK_MS = 48 * 3600_000;

export async function runGasbeton(settings: GasbetonSettings, deps: GasbetonDeps): Promise<GasbetonRunResult> {
  const res: GasbetonRunResult = { created: 0, notified: 0, waiting: 0, skipped: 0, errors: [] };
  if (!settings.enabled || !settings.since) return res;
  const now = deps.now();
  const from = new Date(Math.max(Date.parse(settings.since), now.getTime() - LOOKBACK_MS)).toISOString();
  const list = await deps.candidates(from);
  if (!list.length) return res;
  const marks = await deps.marks(list.map(c => c.bigTaskId));
  let executor: { id: string; name: string } | null | undefined;

  for (const c of list) {
    const mark = marks.get(c.bigTaskId) ?? null;
    // Уже отмеченная задача — только доделать недоделанное (сбой между шагами), заново не отбираем.
    if (!mark) {
      const d = decideGasbeton(c, settings);
      if (d === 'wait') { res.waiting++; continue; }
      if (d === 'skip') { res.skipped++; continue; }
    } else if (mark.taskerTaskId && mark.notify && mark.notify !== 'failed') continue;
    if (!c.facts) { res.waiting++; continue; }
    try {
      if (executor === undefined) executor = await deps.executor();
      if (!executor) { res.errors.push(`исполнитель «${settings.executorName}» не найден в оргструктуре — задайте executor_id`); break; }
      let taskerId = mark?.taskerTaskId ?? null;
      if (!taskerId) {
        if (!mark) await deps.claim(c);
        taskerId = await deps.createTask({
          candidate: c, facts: c.facts, executor,
          deadlineIso: gasbetonDeadline(now, settings.deadlineTime), marker: gasbetonMarker(c.bigTaskId),
        });
        res.created++;
      }
      if (!mark?.notify || mark.notify === 'failed') {
        const st = await deps.notify(executor.id, c.facts, taskerId);
        await deps.setNotify(c.bigTaskId, st);
        if (st === 'sent') res.notified++;
      }
    } catch (e) {
      res.errors.push(`задача БЧ #${c.bigTaskId}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return res;
}

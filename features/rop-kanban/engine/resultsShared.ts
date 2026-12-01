// «Висяки по РОПам», п.6–7 — типы и чистые подсчёты (без БД): общие для движка results.ts и экрана.

export type RPeriod = 'day' | 'week' | 'month';
export const R_PERIODS: readonly RPeriod[] = ['day', 'week', 'month'];
export const R_PERIOD_LABEL: Record<RPeriod, string> = { day: 'Сегодня', week: '7 дней', month: '30 дней' };

export interface RItem {
  id: string;
  title: string;
  managerId: string;
  /** Исход: обучения attended|missed|unmarked|upcoming; большие sold|lost|open; повторка sold|brak|open;
   *  тесты passed|failed|overdue|open; задачи done|overdue|open. */
  outcome: string;
  amount: number;
  at: string;
  url: string | null;
  /** Сделка (большие чеки — сделка задачи; повторка — проданная, иначе сделка задачи) — для дрилл-дауна сделок. */
  dealId?: number | null;
}

export interface ResultsReport {
  period: RPeriod;
  fromDate: string;
  toDate: string;
  generatedAt: string;
  trainings: RItem[];
  tests: RItem[];
  trainerTasks: RItem[];
  big: RItem[];
  repeat: RItem[];
  /** Источники, которые не посчитались (блок показывает пометку вместо нулей). */
  warnings: string[];
  /** Имя и РОП каждого менеджера из списков. */
  people: Record<string, import('./controlShared').CPerson>;
}

export const OUTCOME_LABEL: Record<string, string> = {
  attended: 'был', missed: 'не был', unmarked: 'не отмечено', upcoming: 'предстоит',
  sold: 'продано', lost: 'отказ', brak: 'брак', open: 'в работе',
  passed: 'сдан', failed: 'не сдан', overdue: 'просрочено', done: 'выполнено',
};

export function countBy(list: RItem[]): Record<string, { n: number; sum: number }> {
  const out: Record<string, { n: number; sum: number }> = {};
  for (const x of list) {
    const e = out[x.outcome] ?? { n: 0, sum: 0 };
    e.n++; e.sum += x.amount; out[x.outcome] = e;
  }
  return out;
}

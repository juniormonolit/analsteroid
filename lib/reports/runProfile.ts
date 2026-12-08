// Замеры расчёта отчёта (/api/reports/run, задача 08.12 «Монолитика долго грузит отчёты»).
// Один объект на запуск: время каждого блока (base, plans, activity, calls, clients…),
// ожидание очереди запросов отчёта (семафор) и ожидание соединения из пула. Итог — одна
// строка лога на медленный запуск и поле blocks_ms в журнале report_load. Без ПДн: только
// имена блоков и миллисекунды.

export class RunProfile {
  readonly startedAt = Date.now();
  /** Блок → [начало, конец] (объединение всех задач блока: параллельные считаются по стене). */
  private spans = new Map<string, [number, number]>();
  /** Суммарное ожидание места в очереди запросов отчёта (семафор), мс. */
  queueWaitMs = 0;
  /** Суммарное ожидание свободного соединения пула, мс (пул отчётов меряет сам). */
  poolWaitMs = 0;

  mark(name: string, start: number, end: number): void {
    const prev = this.spans.get(name);
    this.spans.set(name, prev ? [Math.min(prev[0], start), Math.max(prev[1], end)] : [start, end]);
  }

  /** Замерить асинхронный шаг под именем блока. */
  async time<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const s = Date.now();
    try {
      return await fn();
    } finally {
      this.mark(name, s, Date.now());
    }
  }

  blocksMs(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [k, [s, e]] of this.spans) out[k] = e - s;
    return out;
  }

  totalMs(): number {
    return Date.now() - this.startedAt;
  }

  /** `[reports/run] slug=… metrics=N total=…ms wait=… блоки: base=… …` */
  logLine(fields: Record<string, string | number | undefined>): string {
    const head = Object.entries(fields)
      .filter(([, v]) => v !== undefined && v !== '')
      .map(([k, v]) => `${k}=${v}`).join(' ');
    const blocks = Object.entries(this.blocksMs())
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k}=${v}`).join(' ');
    return `[reports/run] ${head} total=${this.totalMs()}ms wait=${Math.round(this.queueWaitMs)}+pool${Math.round(this.poolWaitMs)}ms блоки: ${blocks}`;
  }
}

/** Порог строки лога: быстрые запуски не шумят. */
export const SLOW_RUN_LOG_MS = 3000;

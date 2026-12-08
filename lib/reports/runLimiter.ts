// Ограничитель одновременных SQL одного отчёта (задача 08.12). Блоки отчёта теперь
// стартуют параллельно, и без потолка один тяжёлый отчёт (десятки запросов) занимал бы
// весь пул — остальные пользователи стояли бы в очереди за соединением. Потолок —
// REPORTS_RUN_CONCURRENCY (по умолчанию 6) запросов на один запуск.
import type { RunProfile } from './runProfile';

export type Limiter = <T>(fn: () => Promise<T>) => Promise<T>;

export function createLimiter(max: number, prof?: Pick<RunProfile, 'queueWaitMs'>): Limiter {
  let active = 0;
  const queue: (() => void)[] = [];
  const acquire = (): Promise<void> | null => {
    if (active < max) { active++; return null; }
    return new Promise<void>(r => queue.push(r));
  };
  // Освободившееся место передаётся следующему в очереди напрямую (active не меняется).
  const release = () => {
    const next = queue.shift();
    if (next) next(); else active--;
  };
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    const wait = acquire();
    if (wait) {
      const t = Date.now();
      await wait;
      if (prof) prof.queueWaitMs += Date.now() - t;
    }
    try {
      return await fn();
    } finally {
      release();
    }
  };
}

export function reportRunConcurrency(): number {
  const n = Number(process.env.REPORTS_RUN_CONCURRENCY);
  return Number.isInteger(n) && n > 0 ? n : 6;
}

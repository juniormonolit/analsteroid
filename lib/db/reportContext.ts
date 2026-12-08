// Контекст расчёта отчёта для слоя БД (задача 08.12). Движки отчётов зовут analyticsDb()
// в сотне мест; протаскивать пул/ограничитель параметром — правка каждого. Вместо этого
// роут /api/reports/run запускает расчёт внутри AsyncLocalStorage, и analyticsDb() внутри
// него отдаёт обёртку: каждый query проходит через ограничитель запуска (не больше N SQL
// одного отчёта одновременно), а ожидание соединения пула попадает в замеры.
// Вне контекста (фоновые задачи, прочие роуты) analyticsDb() ведёт себя как раньше.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Limiter } from '@/lib/reports/runLimiter';

export interface ReportDbContext {
  limit: Limiter;
  /** Куда складывать ожидание соединения пула, мс. */
  stats: { poolWaitMs: number };
}

declare global {
  // eslint-disable-next-line no-var
  var __analsteroidReportDbCtx: AsyncLocalStorage<ReportDbContext> | undefined;
}

// Один экземпляр на процесс: роут и lib/db/clients могут оказаться в разных чанках Next.
export const reportDbContext: AsyncLocalStorage<ReportDbContext> =
  (globalThis.__analsteroidReportDbCtx ??= new AsyncLocalStorage<ReportDbContext>());

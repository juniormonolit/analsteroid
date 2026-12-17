'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { FileBarChart2, Search, X } from 'lucide-react';
import { CreateReportButton, NEW_REPORT_ENTITIES } from '@/features/reports/ui/CreateReportButton';
import { useSavedReports, groupSalesReports } from '@/features/reports/lib/salesReportGroups';

// Список отчётов «Продаж» (встреча 17.12). Те же группы и тот же источник, что у раскрывающегося раздела в меню
// (salesReportGroups.ts) — что не видно в меню, не видно и тут. Поиск — по названию отчёта.
const SLUG_LABEL = new Map(NEW_REPORT_ENTITIES.map(e => [e.slug, e.label]));

export function SalesReportsIndex({ login }: { login: string }) {
  const { data: saved = [], isLoading, isError } = useSavedReports();
  const [q, setQ] = useState('');
  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return groupSalesReports(saved, login)
      .map(g => ({ ...g, reports: needle ? g.reports.filter(r => r.name.toLowerCase().includes(needle)) : g.reports }))
      .filter(g => (needle ? g.reports.length > 0 : g.alwaysShow || g.reports.length > 0));
  }, [saved, login, q]);

  return (
    <div className="h-full overflow-y-auto overflow-x-hidden">
      <div className="max-w-6xl mx-auto p-3 sm:p-6 flex flex-col gap-5">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-lg sm:text-xl font-semibold text-[var(--color-text)] mr-auto">Отчёты по продажам</h1>
          <CreateReportButton className="min-h-11 sm:min-h-9 inline-flex items-center gap-1.5 px-3 rounded-lg text-sm font-medium bg-[var(--color-accent)] text-white hover:opacity-90" />
        </div>
        <label className="relative block w-full sm:max-w-sm">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] pointer-events-none" />
          <input
            value={q}
            onChange={e => setQ(e.target.value)}
            placeholder="Поиск по названию отчёта"
            aria-label="Поиск по названию отчёта"
            className="w-full min-h-11 sm:min-h-9 pl-9 pr-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] text-base sm:text-sm text-[var(--color-text)] outline-none focus:border-[var(--color-accent)]"
          />
          {q && (
            <button type="button" onClick={() => setQ('')} aria-label="Очистить поиск"
              className="tap-target absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-[var(--color-text-muted)] hover:text-[var(--color-text)]">
              <X size={14} />
            </button>
          )}
        </label>

        {isLoading ? (
          <p className="text-sm text-[var(--color-text-muted)]">Загрузка…</p>
        ) : isError ? (
          <p className="text-sm text-[var(--color-error)]">Не удалось загрузить отчёты</p>
        ) : groups.length === 0 ? (
          <p className="text-sm text-[var(--color-text-muted)]">Ничего не найдено по «{q}»</p>
        ) : groups.map(g => (
          <section key={g.key} className="flex flex-col gap-2">
            <h2 className="text-[11px] font-medium uppercase tracking-[0.07em] text-[var(--color-text-muted)]">
              {g.title} <span className="normal-case tracking-normal">· {g.reports.length}</span>
            </h2>
            {g.reports.length === 0 ? (
              <p className="text-sm text-[var(--color-text-muted)]">{g.empty}</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {g.reports.map(r => (
                  <Link
                    key={r.id}
                    href={`/sales/saved/${r.id}`}
                    className="min-h-11 flex items-start gap-2.5 p-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] hover:border-[var(--color-accent)] transition-colors"
                  >
                    <FileBarChart2 size={18} className="shrink-0 mt-0.5 text-[var(--color-accent)]" />
                    <span className="min-w-0 flex flex-col">
                      <span className="text-sm font-medium text-[var(--color-text)] break-words">{r.name}</span>
                      {SLUG_LABEL.get(r.reportSlug) && (
                        <span className="text-xs text-[var(--color-text-muted)]">{SLUG_LABEL.get(r.reportSlug)}</span>
                      )}
                    </span>
                  </Link>
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

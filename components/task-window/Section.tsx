'use client';
// Секция левой колонки окна задачи и ссылка «в Битрикс» по месту (переехали из big-deals-kanban/ui/TaskDrawerShared,
// ТЗ 08.12 «единый канбан», этап 1).
import type { ReactNode } from 'react';

/** Ссылка «в Битрикс» прямо там, где читаешь данные из Битрикса (владелец 25.11). */
export function BxLink({ href, children, title, target = '_blank' }: { href: string | null | undefined; children: ReactNode; title?: string; target?: '_blank' | '_top' }) {
  if (!href) return null;
  return (
    <a href={href} target={target} rel="noreferrer" title={title ?? 'Открыть в Битриксе'}
      className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded px-1.5 text-[11.5px] font-normal normal-case tracking-normal text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)]">
      {children}<span aria-hidden>↗</span>
    </a>
  );
}

export function Section({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-3">
      <h3 className="mb-2 flex min-w-0 flex-wrap items-center gap-x-2 text-[12px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
        <span className="min-w-0 flex-1">{title}</span>{extra}
      </h3>
      {children}
    </section>
  );
}

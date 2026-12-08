'use client';
// Поля панели фильтров доски — общие для канбанов (ТЗ 08.12 «единый канбан», этап 1; вынесены из BigFiltersPanel).
import { useEffect, useState } from 'react';

const rub = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
export const FIELD = 'min-h-11 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 text-base text-[var(--color-text)] outline-none focus:border-[var(--color-border-focus)] sm:text-sm';

/** Подпись над полем фильтра. */
export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-xs font-medium text-[var(--color-text-muted)]">{label}</span>
      {children}
    </div>
  );
}

/** Сумма в ₽ с пробелами-разделителями; наружу — число. Применяется по паузе (live) или по blur. */
export function MoneyInput({ value, onChange, placeholder, label, live = false }: {
  value: number | null | undefined; onChange: (v: number | null) => void; placeholder: string; label: string; live?: boolean;
}) {
  const [draft, setDraft] = useState(value ? rub.format(value) : '');
  useEffect(() => { setDraft(value ? rub.format(value) : ''); }, [value]);
  const commit = (d: string) => { const n = Number(d.replace(/\D/g, '').slice(0, 12)); const v = n > 0 ? n : null; if (v !== (value ?? null)) onChange(v); };
  useEffect(() => {
    if (!live) return;
    const t = setTimeout(() => commit(draft), 500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, live]);
  return (
    <input value={draft} onChange={e => setDraft(e.target.value)} onBlur={() => commit(draft)} inputMode="numeric" placeholder={placeholder} aria-label={label}
      className={`${FIELD} tabular-nums ${value ? 'border-[var(--color-accent)]' : ''}`} />
  );
}

/** Целое число дней (≥ N). */
export function DaysInput({ value, onChange, label, placeholder = 'не важно' }: { value: number | null | undefined; onChange: (v: number | null) => void; label: string; placeholder?: string }) {
  return (
    <input type="number" inputMode="numeric" min={1} max={365} value={value ?? ''} placeholder={placeholder} aria-label={label}
      onChange={e => { const n = Number(e.target.value); onChange(n > 0 ? Math.min(365, Math.round(n)) : null); }}
      className={`${FIELD} tabular-nums ${value ? 'border-[var(--color-accent)]' : ''}`} />
  );
}


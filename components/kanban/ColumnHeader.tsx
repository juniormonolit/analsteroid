'use client';
// Шапка колонки канбана — ОДНА на все доски (ТЗ 08.12 «единый канбан», этап 2; вынесена из БЧ TodayColumns, где была
// общей на «Доску» и «Сегодня» с правки владельца 18.11). Вид как у Column повторки: без заливки, цвет колонки — полоской
// слева, заголовок обычным текстом, справа счётчик и «⋯», под ним подсказка и сумма/потенциал.
//
// API:
//   <ColumnHeader title hint count sum color custom menu extra sub>{children}</ColumnHeader>
//     count  — число карточек (форматируется с пробелами);
//     sum    — уже отформатированная сумма/потенциал («1,2 млн ₽»), null/'' — не показываем;
//     color  — CSS-цвет полоски (#hex или var(...)); custom — своя колонка (пунктирная рамка вместо полоски);
//     menu   — пункты «⋯» (MenuItem[]: label, onClick, danger?); пусто — кнопки нет;
//     extra  — что-то перед счётчиком (значок «общая», тревога…);
//     sub    — строки под подсказкой (строка «Итого», метрика гипотезы у повторки);
//     children — строка в самом низу (обычно <SelectAllButton/> в режиме «Выбрать»).
//   <ColumnMenu items/> — меню «⋯» отдельно (Popover — правило 4 CLAUDE.md).
//   <SelectAllButton items select keyOf/> — «Выбрать показанные · N».
import { useState, type ReactNode } from 'react';
import { CheckSquare, MoreHorizontal, SlidersHorizontal } from 'lucide-react';
import { Popover } from '@/components/ui/Popover';
import type { SelectApi } from './useSelection';

const rub = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });

export interface MenuItem { label: string; onClick: () => void; danger?: boolean; disabled?: boolean; title?: string }

/** Меню «⋯» (колонки или карточки). */
export function ColumnMenu({ items, className = '', label = 'Действия с колонкой' }: { items: MenuItem[]; className?: string; label?: string }) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  return (
    <Popover open={open} onOpenChange={setOpen} align="end" className="w-64 max-w-[calc(100vw-16px)] p-1" trigger={
      <button type="button" aria-label={label} title={label}
        className={`tap-target inline-flex h-6 w-6 shrink-0 items-center justify-center rounded hover:bg-black/10 ${className}`}>
        <MoreHorizontal size={16} aria-hidden />
      </button>
    }>
      {items.map(i => (
        <button key={i.label} type="button" disabled={i.disabled} title={i.title} onClick={() => { setOpen(false); i.onClick(); }}
          className={`flex min-h-11 w-full items-center rounded-md px-2 text-left text-sm hover:bg-[var(--color-bg-hover)] disabled:opacity-50 ${i.danger ? 'text-[var(--color-negative)]' : 'text-[var(--color-text)]'}`}>
          {i.label}
        </button>
      ))}
    </Popover>
  );
}

/** «Выбрать показанные · N» под шапкой колонки в режиме выделения. */
export function SelectAllButton<T, K = number>({ items, select, keyOf }: { items: T[]; select: SelectApi<T, K>; keyOf: (c: T) => K }) {
  if (!items.length) return null;
  const all = items.every(c => select.has(keyOf(c)));
  return (
    <button type="button" onClick={() => select.addAll(items)} disabled={all}
      className="inline-flex min-h-9 items-center gap-1 text-xs text-[var(--color-accent)] hover:underline disabled:text-[var(--color-text-muted)] disabled:no-underline">
      <CheckSquare size={13} aria-hidden />{all ? 'Все показанные выбраны' : `Выбрать показанные · ${rub.format(items.length)}`}
    </button>
  );
}

export function ColumnHeader({ title, hint, count, sum, color, custom, menu = [], extra, sub, children }: {
  title: string;
  hint?: string | null;
  count: number;
  sum?: string | null;
  color: string;
  custom?: boolean;
  menu?: MenuItem[];
  extra?: ReactNode;
  sub?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={custom
      ? 'shrink-0 rounded-lg border border-dashed border-[color-mix(in_srgb,var(--color-accent)_40%,transparent)] bg-[var(--color-bg)] px-2 py-1.5'
      : 'shrink-0 rounded-lg px-2 py-1.5'}
      style={custom ? undefined : { borderLeft: `3px solid ${color}` }} title={hint ?? undefined}>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h2 className="flex min-w-0 items-center gap-1 text-sm font-semibold text-[var(--color-text)]">
          {custom && <SlidersHorizontal size={13} className="shrink-0 text-[var(--color-accent)]" aria-hidden />}
          <span className="truncate">{title}</span>
        </h2>
        <span className="flex shrink-0 items-center gap-1 text-[var(--color-text-muted)]">
          {extra}
          <span className="text-sm tabular-nums">{rub.format(count)}</span>
          <ColumnMenu items={menu} className="hover:bg-[var(--color-bg-hover)]" />
        </span>
      </div>
      {(hint || sum) && (
        <div className="flex min-w-0 items-baseline justify-between gap-2 text-xs text-[var(--color-text-muted)]">
          <span className="line-clamp-2 min-w-0">{hint}</span>
          {sum && <span className="shrink-0 tabular-nums">{sum}</span>}
        </div>
      )}
      {sub}
      {children}
    </div>
  );
}

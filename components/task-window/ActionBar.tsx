'use client';
// Ряд действий окна задачи — одно правило на большие, повторку и Задачник (спецификация Fable 25.11, ТЗ 07.12
// «единое окно» шаг 1, ТЗ 08.12 «единый канбан» этап 1): первичное — первым и заливкой, затем частые с акцентной
// рамкой, редкие — в «⋯», формы — в Modal (на телефоне bottom-sheet). Кнопки — данные, а не разметка в каждом файле.
import { useState, type ReactNode } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { Popover } from '@/components/ui/Popover';

// Кнопки заметнее (собрание 26.11: «кнопочки выделить» — серые рамки терялись на фоне описания).
export const primaryBtn = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-[var(--color-accent)] px-4 text-[13px] font-semibold text-[var(--color-text-inverse)] shadow-sm hover:brightness-110 disabled:opacity-50';
export const secondaryBtn = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-[var(--color-accent)] bg-[var(--color-accent-soft)] px-3.5 text-[13px] font-medium text-[var(--color-accent)] hover:brightness-95 disabled:opacity-50';

/** Кнопка ряда. hidden — не показывать (условие прямо в данных). */
export interface ActionItem {
  key?: string;
  label: ReactNode;
  onClick: () => void;
  primary?: boolean;
  hidden?: boolean;
  disabled?: boolean;
  title?: string;
}

/** Пункт меню «⋯». */
export interface MoreItem { key?: string; label: string; onClick: () => void; hidden?: boolean; disabled?: boolean; danger?: boolean; title?: string }

/** «⋯» — редкие действия. Пусто (или всё hidden) — кнопки нет. */
export function MoreMenu({ items }: { items: MoreItem[] }) {
  const [open, setOpen] = useState(false);
  const list = items.filter(m => !m.hidden);
  if (!list.length) return null;
  const item = 'flex min-h-11 w-full items-center rounded px-2.5 text-left text-[13px] hover:bg-[var(--color-bg-hover)] disabled:opacity-50 sm:min-h-9';
  return (
    <Popover open={open} onOpenChange={setOpen} align="end" className="w-64 max-w-[calc(100vw-16px)] p-1"
      trigger={<button type="button" className={`${secondaryBtn} px-2.5`} aria-label="Ещё действия" title="Ещё действия"><MoreHorizontal size={16} /></button>}>
      <div className="flex flex-col">
        {list.map(m => (
          <button key={m.key ?? m.label} type="button" className={`${item} ${m.danger ? 'text-[var(--color-negative)]' : ''}`} disabled={m.disabled} title={m.title}
            onClick={() => { setOpen(false); m.onClick(); }}>{m.label}</button>
        ))}
      </div>
    </Popover>
  );
}

/** Ряд действий: кнопки по порядку, затем extra (готовые кнопки-компоненты, например «В Задачник»), затем «⋯», затем note. */
export function ActionBar({ actions, more = [], extra, note, busy = false }: {
  actions: ActionItem[];
  more?: MoreItem[];
  extra?: ReactNode;
  /** Подсказка в конце ряда («Принять или вернуть — после того, как менеджер сдаст задачу»). */
  note?: ReactNode;
  /** Идёт действие — кнопки неактивны. */
  busy?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {actions.filter(a => !a.hidden).map((a, i) => (
        <button key={a.key ?? (typeof a.label === 'string' ? a.label : i)} type="button" className={a.primary ? primaryBtn : secondaryBtn}
          disabled={busy || a.disabled} title={a.title} onClick={a.onClick}>{a.label}</button>
      ))}
      {extra}
      <MoreMenu items={more} />
      {note}
    </div>
  );
}

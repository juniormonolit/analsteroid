'use client';
// Плавающая панель режима «Выбрать» — одна на все канбаны (ТЗ 08.12 «единый канбан», этап 2; вынесена из доски БЧ).
// Кнопки массовых действий — данными: раздел решает, что можно сделать с выбранным (права — как у одиночного действия).
//
// API:
//   <SelectionBar count actions onClear onExit note?/>
//     actions — SelectionAction[]: { key, label, onClick, tone?: 'primary' | 'danger' | 'default', disabled?, title? };
//     count   — сколько выбрано («Выбрано N»); onClear — «Снять» (видна при count > 0); onExit — × «выйти из режима»;
//     note    — строка под кнопками (например, «принять можно 3 из 5 — остальные не ждут контроля»).
import type { ReactNode } from 'react';
import { X } from 'lucide-react';

export interface SelectionAction {
  key: string;
  label: string;
  onClick: () => void;
  tone?: 'primary' | 'danger' | 'default';
  disabled?: boolean;
  title?: string;
}

const TONE: Record<NonNullable<SelectionAction['tone']>, string> = {
  primary: 'bg-[var(--color-accent)] text-[var(--color-text-inverse)]',
  danger: 'bg-[var(--color-negative)] text-[var(--color-text-inverse)]',
  default: 'border border-[var(--color-border)] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]',
};

export function SelectionBar({ count, actions, onClear, onExit, note }: {
  count: number;
  actions: SelectionAction[];
  onClear: () => void;
  onExit: () => void;
  note?: ReactNode;
}) {
  return (
    <div role="region" aria-label="Выбранные карточки"
      className="fixed bottom-4 left-1/2 z-40 flex w-max max-w-[calc(100vw-32px)] -translate-x-1/2 flex-col items-center gap-1 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-sm shadow-lg">
      <div className="flex min-w-0 flex-wrap items-center justify-center gap-2">
        <span className="font-medium tabular-nums text-[var(--color-text)]">Выбрано {count}</span>
        {actions.map(a => (
          <button key={a.key} type="button" disabled={a.disabled || !count} onClick={a.onClick} title={a.title}
            className={`min-h-11 rounded-lg px-4 disabled:opacity-50 ${TONE[a.tone ?? 'default']}`}>{a.label}</button>
        ))}
        {count > 0 && (
          <button type="button" onClick={onClear} className="min-h-11 rounded-lg px-3 text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">Снять</button>
        )}
        <button type="button" onClick={onExit} aria-label="Выйти из режима выделения" className="tap-target rounded p-1 text-[var(--color-text-muted)] hover:text-[var(--color-text)]"><X size={16} /></button>
      </div>
      {note && <div className="max-w-full text-center text-xs text-[var(--color-text-muted)]">{note}</div>}
    </div>
  );
}

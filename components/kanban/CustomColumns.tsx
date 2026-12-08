'use client';
// «Свои колонки» — одна реализация на все канбаны (ТЗ 08.12 «единый канбан», этап 2; слиты две копии:
// big-deals-kanban/ui/CustomColumnModal.tsx и repeat-kanban/ui/CustomColumns.tsx — те стали обёртками).
// Колонка = название + набор условий своей сущности. Хранение и смысл условий — у раздела, здесь только форма.
//
// API:
//   <CustomColumnModal<F>
//     title            — заголовок окна («Новая колонка в „Сегодня“», «Своя колонка · …»);
//     initial          — { name, filters } | null (новая); isNew — явно «новая» (повторка: черновик-копия с условиями);
//     presets          — заготовки [{ label, name, f }] (только у новой); onPreset(p) — что ещё сделать при выборе (повторка: alert);
//     fields(f, set)   — поля условий раздела (SLOT); set(patch) — слить патч и почистить пустые (clean);
//     clean(f)         — убрать пустые условия (по умолчанию — undefined/null/false/'' и пустые массивы);
//     note(f, empty)   — строка под полями (предпросмотр «подходит сейчас…», подсказка); по умолчанию — «Задайте хотя бы одно условие»;
//     extra            — блоки после note (повторка: «что считать проблемой», «показать всем РОПам»);
//     warning          — предупреждение над кнопками; namePlaceholder;
//     onSave({ name, filters }) — бросает ошибку → показываем; onDelete?() — кнопка «Удалить» с подтверждением; onClose.
//   />
//   <AddColumnTile disabled onClick hint/> — плитка «+ Своя колонка» в конце группы своих колонок.
//   MAX_CUSTOM_COLUMNS = 5.
import { useState, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { FIELD, Field } from './FilterFields';

export const MAX_CUSTOM_COLUMNS = 5;

export interface CustomPreset<F> { label: string; name: string; f: F }
export interface CustomDraft<F> { name: string; filters: F }

/** Убрать пустые условия: undefined/null/false/'' и пустые массивы. */
export function cleanConditions<F extends object>(f: F): F {
  const n = { ...f } as Record<string, unknown>;
  for (const k of Object.keys(n)) {
    const v = n[k];
    if (v === undefined || v === null || v === false || v === '' || (Array.isArray(v) && !v.length)) delete n[k];
  }
  return n as F;
}

export function CustomColumnModal<F extends object, P extends CustomPreset<F> = CustomPreset<F>>({
  title, initial, presets = [], onPreset, fields, clean = cleanConditions, note, extra, warning, namePlaceholder = 'Название колонки',
  onSave, onDelete, onClose, isNew,
}: {
  title: string;
  initial: CustomDraft<F> | null;
  presets?: P[];
  onPreset?: (p: P) => void;
  fields: (f: F, set: (patch: Partial<F>) => void) => ReactNode;
  clean?: (f: F) => F;
  note?: (f: F, empty: boolean) => ReactNode;
  extra?: ReactNode;
  warning?: (f: F) => ReactNode;
  namePlaceholder?: string;
  onSave: (draft: CustomDraft<F>) => Promise<void>;
  onDelete?: () => Promise<void>;
  onClose: () => void;
  /** Новая ли колонка (заготовки видны только у новой); по умолчанию — нет initial. */
  isNew?: boolean;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [f, setF] = useState<F>(initial?.filters ?? ({} as F));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);
  const set = (patch: Partial<F>) => setF(prev => clean({ ...prev, ...patch }));
  const empty = Object.keys(clean(f)).length === 0;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(null);
    try { await fn(); onClose(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };

  return (
    <Modal open onOpenChange={o => { if (!o && !busy) onClose(); }} title={title} desktopWidth="sm:max-w-lg">
      <div className="flex min-w-0 flex-col gap-3 text-sm">
        <Field label="Название">
          <input value={name} onChange={e => setName(e.target.value)} maxLength={40} placeholder={namePlaceholder} className={FIELD} />
        </Field>
        {(isNew ?? !initial) && presets.length > 0 && (
          <div className="flex min-w-0 flex-wrap gap-1.5">
            <span className="w-full text-xs text-[var(--color-text-muted)]">Заготовки — заполнят условия ниже:</span>
            {presets.map(p => (
              <button key={p.label} type="button" onClick={() => { setF(p.f); onPreset?.(p); if (!name.trim()) setName(p.name); }}
                className="min-h-11 rounded-full border border-[var(--color-border)] px-3 text-[13px] text-[var(--color-text)] hover:border-[var(--color-accent)] hover:text-[var(--color-accent)]">{p.label}</button>
            ))}
          </div>
        )}

        {fields(f, set)}

        {note ? note(f, empty) : (
          <p className="text-xs text-[var(--color-text-muted)]">{empty ? 'Задайте хотя бы одно условие.' : 'Колонка покажет карточки, подходящие под все условия сразу.'}</p>
        )}
        {extra}
        {warning?.(f)}
        {err && <p className="text-[var(--color-negative)]">{err}</p>}

        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          {initial && onDelete ? (
            confirmDel ? (
              <span className="flex flex-wrap items-center gap-1">
                <span className="text-[var(--color-text-secondary)]">Удалить колонку?</span>
                <button type="button" disabled={busy} onClick={() => run(onDelete)}
                  className="min-h-11 rounded-lg px-3 font-medium text-[var(--color-negative)] hover:bg-[var(--color-negative-soft)]">Да, удалить</button>
                <button type="button" onClick={() => setConfirmDel(false)} className="min-h-11 rounded-lg px-3 text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">Нет</button>
              </span>
            ) : (
              <button type="button" onClick={() => setConfirmDel(true)} className="min-h-11 rounded-lg px-3 text-[var(--color-negative)] hover:bg-[var(--color-negative-soft)]">Удалить</button>
            )
          ) : <span />}
          <span className="flex gap-2">
            <button type="button" onClick={onClose} className="min-h-11 rounded-lg px-4 text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">Отмена</button>
            <button type="button" disabled={busy || empty || name.trim().length < 2}
              onClick={() => run(() => onSave({ name: name.trim(), filters: clean(f) }))}
              className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 text-[var(--color-text-inverse)] disabled:opacity-50">{busy ? 'Сохраняю…' : 'Сохранить'}</button>
          </span>
        </div>
      </div>
    </Modal>
  );
}

export function AddColumnTile({ disabled, onClick, hint = 'Своя колонка: карточки по вашим условиям' }: { disabled: boolean; onClick: () => void; hint?: string }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={disabled ? `Не больше ${MAX_CUSTOM_COLUMNS} своих колонок` : hint}
      className="flex h-full min-h-40 w-28 shrink-0 flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-[var(--color-border)] text-sm text-[var(--color-text-muted)] hover:border-[var(--color-accent)] hover:text-[var(--color-accent)] disabled:opacity-50 sm:w-40">
      <Plus size={18} aria-hidden /> Своя колонка
    </button>
  );
}

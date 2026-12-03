'use client';

// Единая правка своего сообщения во всех лентах Монолитики (владелец 03.12: «редактирование нужно вообще везде,
// где есть их отправка»): карандаш у своего сообщения → textarea → Сохранить / Отмена. Esc — отмена,
// Enter — сохранить (Shift+Enter — перенос строки); в лентах, где отправка по Cmd/Ctrl+Enter, — submitOn="mod-enter". Карандаш — hover-reveal + tap-target: на таче виден всегда.
// Ошибку сохранения показывает вызывающий (тост/строка) и возвращает false — редактор остаётся открытым.
import { useState } from 'react';
import { Pencil } from 'lucide-react';

export function EditMessageButton({ onClick, disabled, className = '' }: { onClick: () => void; disabled?: boolean; className?: string }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled}
      aria-label="Редактировать сообщение" title="Редактировать"
      className={`hover-reveal tap-target inline-flex shrink-0 items-center rounded p-0.5 text-[var(--color-text-muted)] hover:text-[var(--color-text)] disabled:opacity-40 ${className}`}>
      <Pencil size={12} aria-hidden />
    </button>
  );
}

/** Форма правки. onSave → true — сохранено (форма закрывается вызывающим через onCancel/своё состояние). */
export function MessageEditForm({ initial, onSave, onCancel, busy: busyOuter = false, submitOn = 'enter', className = '' }: {
  initial: string;
  onSave: (text: string) => Promise<boolean>;
  onCancel: () => void;
  busy?: boolean;
  /** Как сохранять с клавиатуры — так же, как в этой ленте отправляют. */
  submitOn?: 'enter' | 'mod-enter';
  className?: string;
}) {
  const [text, setText] = useState(initial);
  const [saving, setSaving] = useState(false);
  const busy = saving || busyOuter;
  const save = async () => {
    const t = text.trim();
    if (!t || busy) return;
    if (t === initial.trim()) { onCancel(); return; }
    setSaving(true);
    try { if (await onSave(t)) onCancel(); } finally { setSaving(false); }
  };
  return (
    <div className={`flex w-full min-w-0 flex-col gap-1.5 ${className}`}>
      <textarea value={text} autoFocus rows={Math.min(8, Math.max(3, initial.split("\n").length + 1))} aria-label="Текст сообщения" maxLength={6000}
        onChange={e => setText(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); }
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && (submitOn === 'enter' ? !e.shiftKey : e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); }
        }}
        className="min-h-11 w-full min-w-0 resize-y rounded-lg border border-[var(--color-border-focus)] bg-[var(--color-bg)] px-3 py-2 text-base text-[var(--color-text)] outline-none sm:w-80 sm:max-w-full sm:text-sm" />
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onCancel} disabled={saving}
          className="min-h-11 rounded-lg border border-[var(--color-border)] px-3 text-[13px] text-[var(--color-text-secondary)] sm:min-h-9">Отмена</button>
        <button type="button" onClick={() => void save()} disabled={busy || !text.trim()}
          className="min-h-11 rounded-lg bg-[var(--color-accent)] px-3 text-[13px] font-medium text-[var(--color-text-inverse)] disabled:opacity-50 sm:min-h-9">{saving ? 'Сохраняю…' : 'Сохранить'}</button>
      </div>
    </div>
  );
}

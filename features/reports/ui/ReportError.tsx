'use client';

/** Отчёт не загрузился: понятный текст и повтор запроса (#14617). */
export function ReportError({ error, busy, onRetry }: { error: unknown; busy: boolean; onRetry: () => void }) {
  // TypeError от fetch — обрыв соединения: ответа не было вовсе.
  const text = error instanceof TypeError
    ? 'Связь с сервером прервалась до того, как отчёт посчитался.'
    : error instanceof Error && error.message ? error.message : 'Отчёт не загрузился.';
  return (
    <div role="alert" className="p-6 text-sm flex flex-col items-start gap-3">
      <div className="text-[var(--color-negative)] max-w-xl">{text}</div>
      <button
        type="button"
        onClick={onRetry}
        disabled={busy}
        className="rounded-md border border-[var(--color-border)] px-3 py-1.5 hover:bg-[var(--color-bg-hover)] disabled:opacity-60"
      >
        {busy ? 'Считаем…' : 'Повторить'}
      </button>
    </div>
  );
}

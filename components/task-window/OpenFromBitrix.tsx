'use client';
// Кнопка к отказу «нужен ваш вход в Битрикс» (16.12, плашка в чате окна БЧ: «…а он устарел. Откройте Монолитику из
// Битрикса» — без кнопки человек, вошедший паролем, не понимал, куда идти). Вход из Битрикса кладёт Монолитике токен
// сотрудника (lib/bitrix/appEntry.ts) — после этого действие от его имени проходит; эту вкладку можно не закрывать.
// В iframe Битрикса ссылка не нужна — надо переоткрыть приложение из левого меню (правило 11: режим — useAppMode).
import { ExternalLink } from 'lucide-react';
import { useAppMode } from '@/lib/hooks/useAppMode';

export function OpenFromBitrix({ className = '' }: { className?: string }) {
  const { isBitrixIframe } = useAppMode();
  if (isBitrixIframe) {
    return <span className={`block text-[var(--color-text-secondary)] ${className}`}>Закройте Монолитику и откройте её снова из левого меню Битрикса, затем повторите.</span>;
  }
  return (
    <span className={`flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 ${className}`}>
      <a href="/api/bitrix/open" target="_blank" rel="noreferrer"
        className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 text-[12.5px] font-medium text-[var(--color-text)] hover:bg-[var(--color-bg-hover)] sm:min-h-9">
        <ExternalLink size={14} aria-hidden /> Открыть Монолитику из Битрикса
      </a>
      <span className="text-[var(--color-text-secondary)]">откроется в новой вкладке — потом вернитесь сюда и повторите</span>
    </span>
  );
}

'use client';
// Шторка справа на 80% ширины (телефон — во весь экран) + затемнённая полоса слева: клик — закрыть; в полосе можно
// «приклеить» карточку доски (aside, от 1280px). Esc — закрыть, если поверх не открыто своё окно (формы, подтверждения —
// Radix role=dialog). Вынесено из окна задачи канбана больших чеков (BigSlide, владелец 25.11) — общее с окном задачи
// канбана повторных (ТЗ 03.12, п. 1). Не Radix Dialog намеренно: поверх открывается карточка клиента (CustomerCardLoader,
// свой портал z-70) — фокус-ловушка Radix не давала бы в ней кликать.
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

export function SlidePanel({ title, onClose, blockEsc = false, aside, children }: {
  title: React.ReactNode; onClose: () => void; blockEsc?: boolean; aside?: React.ReactNode; children: React.ReactNode;
}) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || blockEsc) return;
      if (document.querySelector('[role="dialog"]:not([data-big-slide])')) return;
      // Esc закрывает ТОЛЬКО шторку: без этого то же нажатие доходило до стека useEscapeClose и закрывало заодно
      // панель под ней (окно задачи поверх дриллдауна отчёта — собрание 10.12, п. 2: «выйти неудобно»).
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, blockEsc]);
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, []);
  if (!mounted) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex">
      <div className="relative hidden min-w-0 flex-1 cursor-pointer bg-black/40 sm:block" onClick={onClose}>
        {aside && (
          <div className="pointer-events-none absolute right-3 top-3 hidden w-[min(18rem,calc(100%-24px))] min-[1280px]:block">
            <div className="pointer-events-auto cursor-default" onClick={e => e.stopPropagation()}>{aside}</div>
          </div>
        )}
      </div>
      <div role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined} data-big-slide
        className="slide-panel-in-right relative flex h-dvh w-full max-w-full shrink-0 flex-col overflow-hidden bg-[var(--color-bg)] shadow-2xl sm:w-[80vw] sm:min-w-[min(100vw,720px)]">
        <div className="flex min-w-0 items-start gap-2 border-b border-[var(--color-border)] px-4 py-2.5">
          <h2 className="line-clamp-2 min-w-0 flex-1 break-words text-[15px] font-semibold">{title}</h2>
          {/* Крестик крупный и контрастный (собрание 26.11: серый 18px в углу «не нашли»). */}
          <button type="button" onClick={onClose} aria-label="Закрыть" title="Закрыть (Esc). Черновики сохраняются"
            className="flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-[var(--color-border-strong,var(--color-border))] bg-[var(--color-bg-surface)] px-3 text-[13px] font-semibold text-[var(--color-text)] shadow-sm hover:bg-[var(--color-bg-hover)]">
            <X size={20} strokeWidth={2.5} aria-hidden /><span className="hidden sm:inline">Закрыть</span>
          </button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col">{children}</div>
        {/* Телефон: второй крестик в зоне большого пальца — слева внизу, над полем ввода чата (отправка — справа). */}
        <button type="button" onClick={onClose} aria-label="Закрыть карточку"
          className="absolute bottom-[calc(env(safe-area-inset-bottom)+88px)] left-3 z-10 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--color-text)] text-[var(--color-bg)] shadow-lg sm:hidden">
          <X size={22} strokeWidth={2.5} />
        </button>
      </div>
    </div>,
    document.body,
  );
}

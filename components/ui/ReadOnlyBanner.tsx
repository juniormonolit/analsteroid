'use client';
// Плашка «Режим просмотра» + тост на отказ сервера (роль с флагом role.read_only, lib/auth/readOnly.ts).
// Монтируется AppShell ТОЛЬКО для read-only сессии — остальным ничего не добавляет.
//
// Тост: proxy.ts отвечает на любое изменение 403 с заголовком x-read-only. Чтобы не трогать ~300 мест вызова
// fetch, перехватываем window.fetch один раз: ответ не меняется (вызывающий код сам решает, что делать с 403),
// мы лишь показываем понятное «Режим просмотра: изменения недоступны» вместо безликой ошибки.
import { useEffect, useRef, useState } from 'react';
import { Eye } from 'lucide-react';
import { READ_ONLY_HEADER, READ_ONLY_MESSAGE } from '@/lib/auth/readOnly';

export function ReadOnlyBanner() {
  const [toast, setToast] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const original = window.fetch;
    const patched: typeof window.fetch = async (...args) => {
      const res = await original(...args);
      if (res.status === 403 && res.headers.get(READ_ONLY_HEADER) === '1') {
        setToast(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setToast(false), 4000);
      }
      return res;
    };
    window.fetch = patched;
    return () => {
      if (window.fetch === patched) window.fetch = original;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  return (
    <>
      <div
        role="status"
        className="flex items-center justify-center gap-1.5 px-3 py-1 text-xs font-medium shrink-0 bg-[var(--color-accent-soft)] text-[var(--color-text)] border-b border-[var(--color-border)]"
        title="Ваша роль может только смотреть: изменения данных недоступны"
      >
        <Eye size={13} className="shrink-0" />
        <span className="truncate">Режим просмотра — изменения недоступны</span>
      </div>
      {toast && (
        <div
          role="alert"
          className="fixed left-1/2 -translate-x-1/2 bottom-20 md:bottom-6 z-[100] max-w-[calc(100vw-16px)] px-4 py-2.5 rounded-lg shadow-lg text-sm bg-[var(--color-tooltip-bg)] text-[var(--color-tooltip-text)]"
        >
          {READ_ONLY_MESSAGE}
        </div>
      )}
    </>
  );
}

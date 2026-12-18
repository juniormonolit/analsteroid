'use client';
// Страница ЛК «Шаблоны» — редактор общей библиотеки (TemplatesManager) на всю ширину. ?mock=1 в dev — без сервера.
import { useSearchParams } from 'next/navigation';
import { TemplatesManager } from './TemplatesManager';

export function MyTemplatesPage() {
  const mock = useSearchParams().get('mock') === '1' && process.env.NODE_ENV !== 'production';
  return (
    <div className="mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-3 px-4 py-4 sm:px-6 sm:py-6">
      <h1 className="text-xl font-semibold text-[var(--color-text)]">Шаблоны</h1>
      <TemplatesManager mock={mock} />
    </div>
  );
}

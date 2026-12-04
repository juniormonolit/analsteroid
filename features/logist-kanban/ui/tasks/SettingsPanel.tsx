'use client';
// Настройки канбана запросов логистам v2 (?modal=settings, только canManageLogistKanban): оргструктура логистики
// (кто что видит — OrgSettings сессии «Оргструктура») и ссылка на шаблоны ответов. Блоки черновика 19.11 (робот на
// стадиях, веса приоритета, очереди со своей маршрутизацией — SettingsDrawer) из интерфейса убраны решением 04.12:
// запросы создаёт бизнес-процесс Битрикса, видимость — оргструктура. Файлы черновика удалит сессия уборки.
import Link from 'next/link';
import { FileText } from 'lucide-react';
import { Drawer } from '@/components/ui/Drawer';
import { OrgSettings } from '../org/OrgSettings';

export function SettingsPanel({ onClose }: { onClose: () => void }) {
  return (
    <Drawer open onOpenChange={o => { if (!o) onClose(); }} title="Настройки канбана логиста" desktopWidth="sm:max-w-[960px]">
      <div className="flex min-w-0 flex-col gap-4">
        <section className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-3">
          <FileText size={18} className="shrink-0 text-[var(--color-text-muted)]" aria-hidden />
          <div className="min-w-0 flex-1 basis-60">
            <div className="text-sm font-semibold text-[var(--color-text)]">Шаблоны ответов</div>
            <p className="text-[12.5px] text-[var(--color-text-muted)]">Общие — для всех логистов (или отдельных проектов), личные — у каждого логиста свои. Вид «вопрос менеджеру» и «результат».</p>
          </div>
          <Link href="/logist-kanban/templates" className="inline-flex min-h-11 items-center rounded-lg border border-[var(--color-border)] px-3 text-sm hover:bg-[var(--color-bg-hover)]">
            Открыть шаблоны
          </Link>
        </section>
        <section className="flex min-w-0 flex-col gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[var(--color-text)]">Оргструктура логистики — кто что видит</h3>
            <p className="text-[12.5px] text-[var(--color-text-muted)]">Логист видит свои задачи, руководитель логистов — задачи подчинённых и свои проекты целиком. Посев из Битрикса, ручные правки главнее.</p>
          </div>
          <OrgSettings />
        </section>
      </div>
    </Drawer>
  );
}

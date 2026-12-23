'use client';
import { useQuery } from '@tanstack/react-query';
import type { SavedReport } from '@/lib/saved-reports/types';

// Группы отчётов раздела «Продажи» — ОДИН источник для раскрывающегося раздела в меню (AppShell →
// SalesSidebarSection) и для страницы /sales со списком отчётов (встреча владельца 17.12: «Продажи» в меню
// открывает список отчётов одним нажатием). Что видно — решает /api/saved-reports (общие витрины + свои),
// здесь только раскладка по витринам; права на сам раздел — section.sales (app/(app)/sales/layout.tsx).

export type SalesReportGroupKey = 'rop_monitor' | 'smekalochnaya' | 'repeat' | 'own';

export interface SalesReportGroup {
  key: SalesReportGroupKey;
  title: string;
  /** Показывать группу и пустой (с подписью empty) — как в меню. */
  alwaysShow: boolean;
  empty: string;
  reports: SavedReport[];
}

/** Общий кэш списка отчётов (ключ ['saved-reports'] — его же инвалидируют создание/перемещение/удаление). */
export function useSavedReports() {
  return useQuery<SavedReport[]>({
    queryKey: ['saved-reports'],
    queryFn: async () => {
      const res = await fetch('/api/saved-reports');
      if (!res.ok) return [];
      return res.json();
    },
    staleTime: 30_000,
  });
}

export function groupSalesReports(saved: SavedReport[], login: string): SalesReportGroup[] {
  const shared = (section: string) => saved.filter(r => r.isShared && r.sharedSection === section);
  return [
    { key: 'rop_monitor', title: 'Роп монитор', alwaysShow: true, empty: 'Нет общих отчётов', reports: shared('rop_monitor') },
    { key: 'smekalochnaya', title: 'Отчёты Стаса', alwaysShow: false, empty: '', reports: shared('smekalochnaya') },
    // «Повторные продажи» (задача 10.08): третья витрина, секция 'repeat'.
    { key: 'repeat', title: 'Повторные продажи', alwaysShow: false, empty: '', reports: shared('repeat') },
    { key: 'own', title: 'Избранное', alwaysShow: true, empty: 'Нет сохранённых', reports: saved.filter(r => !r.isShared && r.userLogin === login) },
  ];
}

/** Свои личные маркетинговые отчёты — меню «Маркетинг» (14090). Порядок — как в списке с сервера. */
export function ownMarketingReports(saved: SavedReport[], login: string): SavedReport[] {
  return saved.filter(r => r.reportSlug === 'by-sources' && !r.isShared && r.userLogin === login);
}

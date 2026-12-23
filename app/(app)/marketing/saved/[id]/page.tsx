import { notFound, redirect } from 'next/navigation';
import { getSession } from '@/lib/auth/session';
import { systemDb } from '@/lib/db/clients';
import { loadSavedReport } from '@/lib/saved-reports/load';
import { SalesReportPage } from '@/features/reports/ui/SalesReportPage';
import { AccessDenied } from '@/components/ui/AccessDenied';

// Свои сохранённые маркетинговые отчёты (14090): открываются с правом section.marketing
// (гейт — marketing/layout.tsx), без права на «Продажи». Только отчёты по источникам;
// «свой или расшаренный» — та же проверка, что у /sales/saved/[id].
export default async function MarketingSavedReportPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ new?: string }>;
}) {
  const { id } = await params;
  const { new: newParam } = await searchParams;
  const session = await getSession();
  if (!session) redirect('/login');

  const found = await loadSavedReport(systemDb(), id, session.login);
  if (found.status === 'missing') return notFound();
  if (found.status === 'denied') {
    return <AccessDenied reason="Этот отчёт вам недоступен — он не ваш и не расшарен." />;
  }
  if (found.preset.reportSlug !== 'by-sources') return notFound();

  return <SalesReportPage reportSlug="by-sources" title={found.preset.name} preset={found.preset} isNew={newParam === '1'} />;
}

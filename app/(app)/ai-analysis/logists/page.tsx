import { getSession } from '@/lib/auth/session';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { canSeeLogistCalls } from '@/features/logist-calls/access';
import { LogistCallsHealthPage } from '@/features/logist-calls/ui/LogistCallsHealthPage';

// «Звонки логистов» в разделе аналитики звонков (владелец 21.12): директор+ и руководитель логистики.
export const metadata = { title: 'Звонки логистов — Монолитика' };

export default async function Page() {
  const session = await getSession();
  if (!canSeeLogistCalls(session)) return <AccessDenied reason="Звонки логистов видят директора, администраторы и руководитель логистики." />;
  return <LogistCallsHealthPage />;
}

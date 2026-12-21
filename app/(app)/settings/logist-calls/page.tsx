import { getSession } from '@/lib/auth/session';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { canSeeLogistCalls } from '@/features/logist-calls/access';
import { LogistCallsHealthPage } from '@/features/logist-calls/ui/LogistCallsHealthPage';

// «Звонки логистов: кого чинить» — в «Настройках» (правка владельца 21.12: «убери в настройки,
// не нужна как полноценный раздел»). Видят директор+, администраторы и руководитель логистики
// (action.logist_kanban.manage / action.logist_calls). У последних может не быть section.settings —
// settings/layout.tsx пускает их точечно только на этот адрес (см. LOGIST_CALLS_PATH там).
export const metadata = { title: 'Звонки логистов — Монолитика' };

export default async function Page() {
  const session = await getSession();
  if (!canSeeLogistCalls(session)) return <AccessDenied reason="Звонки логистов видят директора, администраторы и руководитель логистики." />;
  return <LogistCallsHealthPage />;
}

import { redirect } from 'next/navigation';
import { getSession } from '@/lib/auth/session';
import { hasPerm } from '@/lib/auth/perms';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { WinterSandboxPage } from '@/features/winter/WinterSandbox';

// «Зима — песочница» (01.12): глобальный флаг winter_decor + личные демо-переопределения.
// Админы и выше (section.settings или супер-админ) — тот же гейт, что у /api/winter/flag.
export default async function WinterSettingsPage() {
  const session = await getSession();
  if (!session) redirect('/login');
  if (!session.isSuperadmin && !hasPerm(session, 'section.settings')) {
    return <AccessDenied reason="Песочница зимнего оформления — для администраторов." />;
  }
  return <WinterSandboxPage />;
}

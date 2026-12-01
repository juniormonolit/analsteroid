import { redirect } from 'next/navigation';
import { getSession } from '@/lib/auth/session';
import { hasRopKanbanPilot, hasRopStale } from '@/lib/auth/perms';
import { AccessDenied } from '@/components/ui/AccessDenied';

// Гейт скрытого пилота «Канбан РОПа» (задача #9625): личный доступ, не роль. Честное
// «недостаточно прав» на том же адресе (правило Серёги), а не редирект/404.
// С 01.12 раздел открывает и ключ «Висяков» (section.rop_stale, директора/владелец) — им видна только вкладка «Висяки».
export default async function RopKanbanLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session) redirect('/login');
  if (!hasRopKanbanPilot(session) && !hasRopStale(session)) {
    return <AccessDenied reason="Канбан РОПа — закрытый пилот. Доступ выдаётся лично, не по роли." />;
  }
  return <>{children}</>;
}

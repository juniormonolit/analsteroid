import { getSession } from '@/lib/auth/session';
import { hasRopKanbanPilot, hasRopStale } from '@/lib/auth/perms';
import { RopKanbanRoot } from '@/features/rop-kanban/ui/RopKanbanRoot';

export const metadata = {
  title: 'Канбан РОПа — Монолитика',
  robots: { index: false, follow: false, nocache: true },
};

export default async function Page() {
  const session = await getSession();
  return (
    <RopKanbanRoot
      canBoard={hasRopKanbanPilot(session)}
      canStale={hasRopStale(session)}
      canSettings={!!session?.isSuperadmin}
    />
  );
}

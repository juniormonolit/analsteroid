import { getSession } from '@/lib/auth/session';
import { canManageLogistKanban } from '@/features/logist-kanban/engine/requests/actor';
import { LogistKanbanPage } from '@/features/logist-kanban/ui/LogistKanbanPage';

export const metadata = {
  title: 'Канбан логиста — Монолитика',
  robots: { index: false, follow: false, nocache: true },
};

// Гейт раздела — в layout.tsx; здесь только право на «Настройки» (оргструктура, шаблоны): руководитель логистики / админ.
export default async function Page() {
  const session = await getSession();
  return <LogistKanbanPage canManage={!!session && canManageLogistKanban(session)} />;
}

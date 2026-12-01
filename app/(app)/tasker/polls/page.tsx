import { getSession } from '@/lib/auth/session';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { canManageTemplates } from '@/features/tasker/engine/templates';
import { PollTemplatesPage } from '@/features/tasker/meetings/polls/ui/PollTemplatesPage';

export const metadata = {
  title: 'Опросы собраний — Задачник — Монолитика',
  robots: { index: false, follow: false, nocache: true },
};

// «Задачник → Опросы собраний» (ТЗ tz/2026-11-30_tasker.md п.8): шаблоны опроса после планёрки. Гейт раздела — layout.tsx;
// здесь — админы+ (то же право, что у настроек Задачника: «Администратор», супер-админ, action.tasker.templates).
export default async function Page() {
  const session = await getSession();
  if (!session || !canManageTemplates(session)) {
    return <AccessDenied reason="Шаблоны опросов после собраний правят администраторы." />;
  }
  return <PollTemplatesPage />;
}

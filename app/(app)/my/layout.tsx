import { redirect } from 'next/navigation';
import { getSession } from '@/lib/auth/session';
import { hasPerm } from '@/lib/auth/perms';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { profileNavProps } from '../profile/profileNavProps';
import { LkNavInBitrix } from '../repeat-kanban/LkNavInBitrix';

// Гейт «Моих задач» (MY_TASKS_SPEC.md): право section.my_tasks на весь раздел. Внутри Битрикса — с меню ЛК, как Задачник.
export default async function MyTasksLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session) redirect('/login');
  if (!hasPerm(session, 'section.my_tasks')) {
    return <AccessDenied reason="«Мои задачи» открыты сотрудникам продаж и логистики." />;
  }
  return <LkNavInBitrix nav={await profileNavProps(session)}>{children}</LkNavInBitrix>;
}

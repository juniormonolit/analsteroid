import type { SessionUser } from '@/lib/auth/session';
import { isViewAllRole } from '@/lib/auth/readOnly';

/** «Звонки логистов» (владелец 21.12): директор и выше + руководитель логистики («Руководитель видит»).
 *  Директор/Администратор/супер-админ — по роли; руководитель логистики — право action.logist_kanban.manage;
 *  остальным — пофамильно action.logist_calls. Без серверных зависимостей: используется и в меню AppShell. */
export function canSeeLogistCalls(session: Pick<SessionUser, 'isSuperadmin' | 'roleName' | 'permissions'> | null | undefined): boolean {
  if (!session) return false;
  return session.isSuperadmin || session.roleName === 'Администратор' || session.roleName === 'Директор' || isViewAllRole(session)
    || session.permissions.includes('action.logist_kanban.manage') || session.permissions.includes('action.logist_calls');
}

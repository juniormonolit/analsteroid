import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { getSession } from '@/lib/auth/session';
import { hasPerm } from '@/lib/auth/perms';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { canSeeLogistCalls } from '@/features/logist-calls/access';
import { SettingsSidebar } from './SettingsSidebar';

// «Звонки логистов» (правка владельца 21.12: «убери в настройки»). Их видит руководитель логистики
// (action.logist_kanban.manage / action.logist_calls), у которого section.settings обычно нет.
// Пускаем его ТОЛЬКО на этот адрес: многие вкладки настроек своего гейта не имеют и полагаются на
// этот layout, поэтому общий вход ему не открываем. Путь — из x-pathname (ставит proxy.ts).
const LOGIST_CALLS_PATH = '/settings/logist-calls';

export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session) redirect('/login');

  const canViewSettings = hasPerm(session, 'section.settings');
  const canManageUsers = hasPerm(session, 'action.users.manage');
  // Права v2: вход в /settings — section.settings ИЛИ action.users.manage.
  // Раньше был единственный гейт section.settings, из-за чего «Настройки» и
  // «Пользователи» были неразделимы: убрать у роли section.settings означало
  // потерять и управление пользователями. Теперь это два независимых входа —
  // конкретные вкладки (Таблицы/Метрики/...) внутри всё равно требуют
  // section.settings отдельно (см. их собственные layout.tsx и API-роуты).
  // Задача 3045, шаг 1: честный отказ на том же адресе вместо молчаливого
  // redirect(firstAllowedPath(session)) — см. комментарий в section-layout'ах.
  const canLogistCalls = canSeeLogistCalls(session);
  const path = (await headers()).get('x-pathname') ?? '';
  const logistCallsOnly = !canViewSettings && !canManageUsers && !session.isSuperadmin
    && canLogistCalls && (path === LOGIST_CALLS_PATH || path.startsWith(LOGIST_CALLS_PATH + '/'));
  if (!canViewSettings && !canManageUsers && !session.isSuperadmin && !logistCallsOnly) {
    return (
      <AccessDenied reason="Системные настройки приложения — метрики, таблицы, роли, боты. Доступ выдаёт администратор в «Настройки → Роли»." />
    );
  }

  return (
    // Телефон: навигация настроек — горизонтальные табы над контентом; md+: сайдбар слева
    <div className="flex flex-col md:flex-row h-full overflow-hidden">
      {/* md:w-48→md:w-60 (правка 10.07, msg 500): «Режим дневного плана» и другие
          длинные названия разделов еле влезали в 192px, обрезаясь/переносясь.
          Контентная часть (flex-1 справа) не тронута — растёт колонка НАВИГАЦИИ. */}
      {/* min-w-0 — задача 2779 (проверка «та же болячка» на других лентах вкладок):
          на телефоне <nav overflow-x-auto> внутри рендерит горизонтальную ленту
          разделов настроек (SettingsSidebar, whitespace-nowrap shrink-0 пункты).
          Без min-w-0 на этом flex-item тот же риск, что был у ManagerTabBar —
          пункты могли распереть <aside> шире вьюпорта вместо скролла внутри
          собственного overflow-x-auto. */}
      <aside className="md:w-60 min-w-0 shrink-0 border-b md:border-b-0 md:border-r border-[var(--color-border)] bg-[var(--color-bg-surface)] flex flex-col">
        <div className="px-4 py-3 border-b border-[var(--color-border)] hidden md:block">
          <h2 className="text-sm font-semibold text-[var(--color-text)]">Настройки</h2>
        </div>
        <nav className="flex md:flex-col md:flex-1 py-1.5 md:py-2 overflow-x-auto">
          <SettingsSidebar
            canViewSettings={canViewSettings}
            canManageUsers={canManageUsers}
            isSuperadmin={session.isSuperadmin}
            canLogistCalls={canLogistCalls}
          />
        </nav>
      </aside>
      <div className="flex-1 overflow-auto min-w-0">
        {children}
      </div>
    </div>
  );
}

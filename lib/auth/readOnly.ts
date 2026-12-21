// Режим «только чтение» (роль «Маркетолог», владелец 21.12: «права на просмотр всего, но без возможности
// что-то поменять»). Единственный центральный механизм — НЕ правки по 300 роутам:
//
//   * флаг роли `role.read_only` (каталог прав, lib/auth/perms.ts → PERM_ACTIONS) — роль ничего не меняет;
//   * proxy.ts отсекает ВСЕ мутирующие запросы (POST/PUT/PATCH/DELETE) под /api у такой сессии ответом
//     403 READ_ONLY_MESSAGE — кроме белого списка READ_ONLY_ALLOW ниже (вход/выход, личные настройки, свои
//     сохранённые виды отчётов, POST-запросы, которые на самом деле только читают: отчёты, графики, предпросмотры);
//   * UI: useReadOnly() прячет кнопки там, где дёшево; на остальное — тост на 403 (components/ui/ReadOnlyToast).
//
// Суперадмин read-only не бывает (как и в hasPerm — «не может залочить сам себя»).
// Модуль без серверных зависимостей: его импортируют proxy.ts, клиентские компоненты и тест.
import type { SessionUser } from './session';

export const READ_ONLY_PERM = 'role.read_only';
export const READ_ONLY_MESSAGE = 'Режим просмотра: изменения недоступны';
/** Заголовок ответа 403 — по нему клиентский перехватчик отличает «режим просмотра» от прочих 403. */
export const READ_ONLY_HEADER = 'x-read-only';

/** Роль «смотрит всё»: срез данных как у Администратора (FULL_ACCESS_ROLES), но с флагом role.read_only. */
export const VIEW_ALL_ROLE = 'Маркетолог';

type S = Pick<SessionUser, 'isSuperadmin' | 'permissions'> | null | undefined;

export function isReadOnlySession(s: S): boolean {
  return !!s && !s.isSuperadmin && s.permissions.includes(READ_ONLY_PERM);
}

/** Проверки ВИДИМОСТИ «Администратор/Директор видят всех» — роль-смотритель видит то же. Не для гейтов изменения. */
export function isViewAllRole(s: Pick<SessionUser, 'roleName'> | null | undefined): boolean {
  return !!s && s.roleName === VIEW_ALL_ROLE;
}

export const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// Белый список для read-only сессии. Строка — точный путь или префикс сегмента ('/api/reports' пропускает и
// '/api/reports/run', но не '/api/reports-x'). Значение — разрешённые методы (null = любые мутирующие).
// Сюда — ТОЛЬКО то, что (а) не меняет общих данных, или (б) меняет лишь собственные настройки смотрящего.
// Неизвестный роут = запрещён (безопасный дефолт): новая «читающая» POST-ручка, забытая здесь, даст тост,
// а не тихую запись. Проверено по всем 307 роутам с мутирующими методами (WORKLOG 21.12).
const ALLOW: ReadonlyArray<readonly [string, ReadonlyArray<string> | null]> = [
  // — Вход/выход и внешние входы без cookie-сессии (не трогаем: у них своя авторизация) —
  ['/api/auth', null],
  ['/api/invite', null],
  ['/api/bitrix', null],                    // вход из iframe Битрикса, вебхуки событий/задач
  ['/api/telephony/webhook', null],
  ['/api/logist-requests/trigger', null],
  ['/api/oauth', null],                     // MCP-коннектор: OAuth
  ['/api/mcp', null],                       // MCP: свой Bearer-токен, данные режет срез
  ['/api/tv/device', null],                 // телевизор без сессии
  // — Телеметрия и «прочитано» (пишут только про самого смотрящего) —
  ['/api/activity', null],
  ['/api/changelog/seen', null],
  ['/api/notifications', ['PATCH']],
  ['/api/big-deals-kanban/task', null],     // уточняется ниже: только …/seen (см. isReadOnlyAllowed)
  ['/api/tasker/tasks', null],              // уточняется ниже: только …/seen
  // — Личные настройки аккаунта —
  ['/api/me', null],                        // тема, масштаб, ui-mode, свои отделы, пароль, PIN, подписки бота
  ['/api/profile/cover', null],
  ['/api/profile/cosmetics', null],         // надеть/снять своё (покупки — /api/shop, /api/profile/randomizer — нет)
  ['/api/user-highlights', null],           // своя подсветка метрик
  ['/api/kanban-marks', null],              // свои «Недавние/Избранное» окон задач
  // — Свои сохранённые виды отчётов (каждый видит и правит только своё; витринные — по action.shared_reports.manage,
  //   которого у смотрителя нет, роут отказывает сам) —
  ['/api/saved-reports', null],
  ['/api/report-groups', null],
  ['/api/charts/saved', null],
  ['/api/my-report/templates', null],
  // — POST, которые только читают (параметры отчёта не влезают в GET) —
  ['/api/reports', ['POST']],               // run, by-periods, metric-series, client-tail(+drill), product-matrix(+transitions)
  ['/api/charts', ['POST']],                // когорты, выживаемость стадий и их drill «сделки»
  ['/api/manager-card', ['POST']],          // ЛК: карточка, активность, продажи по дням, план/факт, команда, отдел
  ['/api/my-report', ['POST']],
  ['/api/rating', ['POST']],
  ['/api/presentation', ['POST']],
  ['/api/offload/tree', ['POST']],
  ['/api/offload/deals', ['POST']],         // НЕ /api/offload/close — она закрывает сделки
  ['/api/repeat-kanban/analytics/drill', ['POST']],
  ['/api/rop-kanban/control/deals', ['POST']],
  ['/api/tasker/snapshot', ['POST']],
  ['/api/tasker/availability', ['POST']],
  ['/api/tasker/busy', ['POST']],
  ['/api/geo/resolve', ['POST']],
  // предпросмотры (рендер без сохранения)
  ['/api/widget-constructor/preview', ['POST']],
  ['/api/tasker/meetings/preview', ['POST']],
  ['/api/repeat-kanban/templates/render', ['POST']],
  ['/api/logist-kanban/templates/render', ['POST']],
  ['/api/settings/bots/scenarios/preview', ['POST']],
  ['/api/settings/bots/how-are-we/preview', ['POST']],
  ['/api/settings/badges/quest-templates/preview', ['POST']],
];

function matches(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(prefix + '/');
}

/** Можно ли read-only сессии этот запрос. Немутирующие методы — всегда можно. */
export function isReadOnlyAllowed(pathname: string, method: string): boolean {
  const m = method.toUpperCase();
  if (!MUTATING_METHODS.has(m)) return true;
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  // Окна задач: из всего поддерева разрешена только отметка «просмотрено» своим пользователем.
  if (matches(path, '/api/big-deals-kanban/task') || matches(path, '/api/tasker/tasks')) {
    return m === 'POST' && /\/[^/]+\/seen$/.test(path);
  }
  return ALLOW.some(([prefix, methods]) => matches(path, prefix) && (methods === null || methods.includes(m)));
}

/** Ответ 403 «режим просмотра». Стандартный Response — модуль общий для proxy и клиента. */
export function readOnlyForbidden(): Response {
  return Response.json(
    { error: READ_ONLY_MESSAGE, readOnly: true },
    { status: 403, headers: { [READ_ONLY_HEADER]: '1' } },
  );
}

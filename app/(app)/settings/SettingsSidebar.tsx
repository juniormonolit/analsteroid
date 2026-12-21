'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

// Группировка навигации «Настройки» (бриф 09.07, п.1): страниц стало много (Права v2 +
// карточка менеджера v2 добавили Роли/Матрицу прав/Веса скоринга/Режим дневного плана
// поверх исходных Таблиц/Метрик/Цветов/Календаря) — один плоский список стал нечитаемым.
// Три смысловые группы, каждая рендерится, только если в ней есть хотя бы один
// доступный пункт (иначе висит пустой заголовок).
interface NavGroup {
  label: string;
  items: { href: string; label: string; visible: boolean }[];
}

export function SettingsSidebar({
  canViewSettings,
  canManageUsers,
  isSuperadmin,
  canLogistCalls,
}: {
  // section.settings — «Справочники» в узком смысле (Таблицы/Метрики/Цвета/Календарь).
  // Права v2: раздел /settings стал доступен и без него (см. layout.tsx) — тем, у
  // кого есть только action.users.manage, чтобы не терять «Пользователи».
  canViewSettings: boolean;
  canManageUsers: boolean;
  isSuperadmin: boolean;
  // canSeeLogistCalls: директор+, админ, руководитель логистики (features/logist-calls/access.ts).
  canLogistCalls: boolean;
}) {
  const pathname = usePathname();

  const groups: NavGroup[] = [
    {
      label: 'Пользователи и права',
      items: [
        { href: '/settings/users', label: 'Пользователи', visible: canManageUsers },
        { href: '/settings/org-structure', label: 'Оргструктура', visible: canManageUsers },
        { href: '/settings/roles', label: 'Роли', visible: isSuperadmin },
        { href: '/settings/rights-matrix', label: 'Матрица прав', visible: isSuperadmin },
      ],
    },
    {
      label: 'Расчёты',
      items: [
        // «Веса скоринга» убраны из навигации: веса теперь задаются на строке оси в
        // «Шаблонах карточек» (задача владельца 30.07). Сама страница осталась указателем.
        { href: '/settings/daily-plan-mode', label: 'Режим дневного плана', visible: isSuperadmin },
        // Режим «Последние N закрытых сделок» и пороги «зомби» (ТЗ владельца 28.09).
        { href: '/settings/deal-batches', label: 'Пачки сделок и зомби', visible: isSuperadmin },
        // Разметка «Нет цены/Есть цена/Спорно» (задача 01.09) — метрики скорости
        // озвучивания цены; влияет на цифры всей компании — только супер-админ.
        { href: '/settings/price-stages', label: 'Цена: разметка стадий', visible: isSuperadmin },
        { href: '/settings/customer-categories', label: 'Категории клиентов', visible: isSuperadmin },
        // «Что предложить» (cross-sell) переехал в «Ещё» → /cross-sell (правка владельца 22.10).
        { href: '/settings/client-card', label: 'Карточка клиента', visible: isSuperadmin },
        // «Геймификация» (задача 2655, перекомпоновано в табы 2741): каталог бейджей,
        // штрафы, XP, квесты, магазин, гача, выплаты, инвентарь + дашборд экономики
        // первым табом. Роут не менялся (/settings/rewards) — старые ссылки не 404.
        { href: '/settings/rewards', label: 'Геймификация', visible: isSuperadmin },
        // Шаблоны карточек (бриф 10.07) — единственный пункт этой группы БЕЗ
        // superadmin-only: явное решение владельца «админ должен видеть и менять»
        // (в отличие от весов/режима плана рядом — те остаются супер-админ-only).
        { href: '/settings/card-templates', label: 'Шаблоны карточек', visible: canViewSettings },
        // Движок диагностики (ТЗ №1, 10.09): фаза 0 — проверки данных.
        { href: '/settings/diagnostics', label: 'Диагностика', visible: isSuperadmin },
      ],
    },
    {
      label: 'Боты',
      items: [
        // Гейт как у «Шаблонов карточек»: админ (section.settings), без superadmin-only.
        { href: '/settings/bots', label: 'Боты', visible: canViewSettings },
      ],
    },
    {
      label: 'Мониторинг',
      items: [
        // Логи сервера Битрикса по SFTP (16.09): нагрузка, долгие SQL, наша доля запросов, оповещения.
        { href: '/settings/bitrix-diag', label: 'Логи Битрикса', visible: isSuperadmin },
      ],
    },
    {
      label: 'Справочники',
      items: [
        // Корзина отчётов (задача 3045, §4): у общей корзины наконец есть адрес.
        // Гейт — section.settings, как у самой страницы; витринные отчёты внутри
        // всё равно фильтрует API по action.shared_reports.manage.
        { href: '/settings/trash', label: 'Корзина отчётов', visible: canViewSettings },
        { href: '/settings/tables', label: 'Таблицы', visible: canViewSettings },
        { href: '/settings/metrics', label: 'Метрики', visible: canViewSettings },
        { href: '/settings/metric-colors', label: 'Цвета метрик', visible: canViewSettings },
        { href: '/settings/working-calendar', label: 'Календарь', visible: canViewSettings },
        // Витрина талисмана (22.10): позы и помощник-«скрепка» для вкладки «ИИ-анализ звонков».
        { href: '/settings/mascot', label: 'Монолитик', visible: canViewSettings },
        // Зимнее оформление (01.12): флаг для всех + личная песочница; админы и выше.
        { href: '/settings/winter', label: 'Зима — песочница', visible: canViewSettings || isSuperadmin },
        // ИИ-анализ звонков (22.10): промпт (просмотр) и журнал запусков — только супер-админ.
        { href: '/settings/ai-analysis', label: 'ИИ-анализ звонков', visible: isSuperadmin },
        // «Звонки логистов: кого чинить» (21.12) — переехали сюда из «Ещё» по правке владельца.
        { href: '/settings/logist-calls', label: 'Звонки логистов', visible: canLogistCalls },
      ],
    },
  ]
    .map(g => ({ ...g, items: g.items.filter(i => i.visible) }))
    .filter(g => g.items.length > 0);

  return (
    <>
      {groups.map((g, gi) => (
        // На телефоне (горизонтальные табы) группы идут ПОДРЯД в одном ряду —
        // разделитель слева (border-l); на md+ (вертикальный сайдбар) — сверху
        // (border-t) с отступом, заголовок группы виден только на md+.
        <div
          key={g.label}
          className={gi > 0 ? 'ml-1 pl-1 border-l border-[var(--color-border)] md:ml-0 md:pl-0 md:mt-3 md:pt-2 md:border-l-0 md:border-t' : ''}
        >
          <div className="hidden md:block px-4 pt-1 pb-1 text-[10px] font-bold uppercase tracking-wide text-[var(--color-text-muted)]">
            {g.label}
          </div>
          <div className="flex md:flex-col">
            {g.items.map(item => (
              <Link
                key={item.href}
                href={item.href}
                className={`block whitespace-nowrap shrink-0 px-3 md:px-4 py-2 text-sm rounded-md mx-1 md:mx-2 my-0.5 transition-colors ${
                  pathname.startsWith(item.href)
                    ? 'bg-[var(--color-accent)]/10 text-[var(--color-accent)] font-medium'
                    : 'text-[var(--color-text)] hover:bg-[var(--color-border)]'
                }`}
              >
                {item.label}
              </Link>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}

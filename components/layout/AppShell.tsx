'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { SIDEBAR_COOKIE } from '@/lib/sidebar-cookie';
import { useQueryClient } from '@tanstack/react-query';
import {
  BarChart3,
  ChevronDown, ChevronRight, ChevronLeft, LogOut, Settings,
  BarChart2, ClipboardList, ListChecks, Network, Gauge, X, Bell, LayoutGrid, Smartphone,
  MessageCircle, LineChart, Trophy, PackageOpen, Users, CalendarRange, Presentation, Tv,
  Lightbulb, Repeat2, Grid3x3, RotateCcw, Map, Truck, LayoutDashboard, Target, Puzzle, Waypoints, Columns3, Megaphone, Tags, PackageCheck, GitFork, UserX, Eye,
  Star, ArrowUp, ArrowDown, ArrowUpDown,
  ListTodo,
} from 'lucide-react';
import { useAppMode } from '@/lib/hooks/useAppMode';
import type { SessionUser } from '@/lib/auth/session';
import { hasPerm, hasRopKanbanPilot, hasRopStale, isReportAdmin, type PermKey } from '@/lib/auth/perms';
import { isViewAllRole, isReadOnlySession } from '@/lib/auth/readOnly';
import { ReadOnlyProvider } from '@/lib/hooks/useReadOnly';
import { ReadOnlyBanner } from '@/components/ui/ReadOnlyBanner';
import { Avatar } from '@/components/ui/Avatar';
import { Tooltip, TooltipProvider } from '@/components/ui/Tooltip';
import { Popover } from '@/components/ui/Popover';
import { QueryProvider } from '@/components/providers/QueryProvider';
import { KulikovLockup, KulikovHead } from '@/components/ui/KulikovBrand';
import { MltCoinDefs } from '@/components/icons/MltCoin';
import type { SavedReport, TrashedReport } from '@/lib/saved-reports/types';
import { ChangelogPanel } from '@/features/changelog/ui/ChangelogPanel';
import { useChangelogQuery } from '@/features/changelog/ui/useChangelogQuery';
import { IdeasPanel } from '@/features/ideas/ui/IdeasPanel';
import { useTheme } from '@/lib/hooks/useTheme';
import { CreateReportButton } from '@/features/reports/ui/CreateReportButton';
import { useSavedReports, groupSalesReports, ownMarketingReports, type SalesReportGroupKey } from '@/features/reports/lib/salesReportGroups';
import { canViewRealizations } from '@/lib/realizations/access';
import { canUseDismissal } from '@/features/dismissal/access';
import { canSeeLogistCalls } from '@/features/logist-calls/access';
import { canViewBigBrother } from '@/lib/activity/access';
import { ActivityTracker } from '@/components/activity/ActivityTracker';
import { MARKETING_PRESETS } from '@/lib/marketing/presets';
import { BottomTabBar } from '@/components/layout/BottomTabBar';
import { WinterProvider } from '@/features/winter/WinterProvider';
import { SnowLayer } from '@/features/winter/SnowLayer';
import { WinterGarland, WinterThemeToggle } from '@/features/winter/WinterDecor';
import { ThemeQuickToggle } from './ThemeQuickToggle';
import { useNavFavorites } from '@/components/layout/navFavorites';

// Ширина развёрнутого сайдбара (задача 1575, полировка шапки/меню): было 260 —
// «Менеджеры - Повторные» / «Товары - Сравнительный» и другие длинные имена
// сохранённых отчётов переносились на 2 строки, слоган под лого не помещался
// целиком. +17% (не «гигантизм», как просил владелец) убирает перенос у типичных
// имён отчётов и даёт слогану место — см. BRAND_TAGLINE_CLS ниже, там же кегль/
// трекинг слогана уменьшены как вторая линия защиты. Основная область отчётов
// пересчитывается сама (flex-1 у контейнера main, см. AppShell) — доп. правок
// раскладки контента не требуется, проверено на 1366px (WORKLOG 10.07).
const SIDEBAR_WIDTH_EXPANDED = 305;
const SIDEBAR_WIDTH_COLLAPSED = 52;

/* Общий паттерн пункта 1-го уровня — дизайн-проход 16.07 (задача Иосифа
   «пункты должны читаться»): чуть выше строка (py-2), крупнее межиконный зазор,
   font-medium у неактивных (не полужирный — контраст с активным сохраняется),
   иконка подсвечивается на hover всей строки (group). */
// В свёрнутой рельсе (52px) иконка центрируется (justify-center) — иначе она
// прижата влево паддингом и не совпадает по вертикали с центрированным лого
// (правка Иосифа 17.07). Развёрнутый вид — как был.
function navItemBase(collapsed: boolean): string {
  // В свёрнутой рельсе: justify-center + !mx-0 — иначе w-full(100%)+mx-1 сдвигает
  // бокс кнопки на 4px вправо, и центр иконки не совпадает с центром лого
  // (замерено на стенде: 29.5 против 25.5px). Развёрнутый вид — как был (mx-1).
  return `group flex items-start gap-3 px-2.5 py-2 mx-1 my-0.5 rounded-[10px] text-[13.5px] font-medium leading-[1.35] relative transition-colors${collapsed ? ' justify-center !mx-0' : ''}`;
}
// Активный пункт — ТОЛЬКО заливка + цвет (задача 2055, решение Серёги: «он же и
// так светится»): левая полоска-::before (аналог .sb-item.active::before из мока,
// бывший NAV_ITEM_ACTIVE_BAR) дублировала заливку и убрана отовсюду в сайдбаре —
// паттерн Linear/Notion, у активного пункта только fill.
const NAV_ITEM_ACTIVE = 'bg-[var(--color-sidebar-active-bg)] text-[var(--color-sidebar-active)] font-semibold';
const NAV_ITEM_INACTIVE = 'text-[var(--color-sidebar-text)] hover:bg-[var(--color-sidebar-hover-bg)]';

function navIconCls(active: boolean) {
  return active
    ? 'text-[var(--color-sidebar-active)] mt-px'
    : 'text-[var(--color-sidebar-text-muted)] mt-px transition-colors group-hover:text-[var(--color-sidebar-active)]';
}

// Тултип пункта навигации на свёрнутой рельсе (задача 1688, кейс 6 UI/UX-
// аудита, макет case6-sidebar-variant-b-rail-tooltip.png) — обёртка
// components/ui/Tooltip.tsx (Radix, портал в body + collision detection), а
// НЕ самописный getBoundingClientRect/CSS group-hover: пункты «Продажи/
// Реализация/Маркетинг/Найм» лежат внутри скроллируемого <nav
// overflow-y-auto> (автоскролл при DnD, см. выше в файле) — по спецификации
// CSS overflow-y отличный от visible вынуждает браузер вычислить overflow-x
// как auto, то есть <nav> обрезал бы любой absolute-тултип, торчащий за
// пределы 52px рельсы. Radix Tooltip рендерит контент через портал с
// position:fixed, что не подчиняется этому клиппингу.
function RailTooltip({ collapsed, label, children }: { collapsed: boolean; label: string; children: React.ReactNode }) {
  return (
    <Tooltip content={label} side="right" disabled={!collapsed}>
      {children}
    </Tooltip>
  );
}


// Тумблер «Про/Лайт» из сайдбара убран целиком (правка Иосифа 16.07) — остался
// только в ЛК (ProfilePage). Ниже ThemeSync: досинхронизация зеркала
// localStorage.theme с серверным users.theme (переключатель — в ЛК) — компонент
// ничего не рендерит, только держит хук живым в дереве всех авторизованных
// страниц (хук на react-query обязан жить ПОД QueryProvider, который монтирует
// сам AppShell).
function ThemeSync() {
  useTheme();
  return null;
}

function SalesSidebarSection({ collapsed, pathname, user }: { collapsed: boolean; pathname: string; user: SessionUser }) {
  // По умолчанию раскрыт только «Роп монитор», остальные группы отчётов свёрнуты —
  // правка владельца 27.11 («отчёты по продажам по умолчанию скрыты, кроме РОП монитор»).
  // Группа с открытым сейчас отчётом раскрывается сама (эффект ниже).
  const [openStd, setOpenStd] = useState(true);
  const [openFav, setOpenFav] = useState(false);
  const [openShared, setOpenShared] = useState(false);
  const [openRepeat, setOpenRepeat] = useState(false);
  const qc = useQueryClient();

  // Источник и раскладка по витринам — общие со страницей /sales (features/reports/lib/salesReportGroups.ts).
  const { data: savedReports = [] } = useSavedReports();
  const reportGroups = groupSalesReports(savedReports, user.login);
  const groupOf = (k: SalesReportGroupKey) => reportGroups.find(g => g.key === k)!.reports;

  // Корзина отчётов переехала в ЛК (ReportsTrashCard, задача Иосифа 16.07 —
  // оптимизация меню): здесь остался только список живых отчётов.

  // Переименование/удаление отчёта (задача 1605, финальное решение владельца
  // 10.07/3): раньше карандаш+корзинка жили тут, в строке сайдбара — владелец
  // забраковал ПОСЛЕ трёх раундов вёрстки («туда просто так мышкой никто не
  // лазит») и перенёс их в заголовок ОТКРЫТОГО отчёта (см. h1 в
  // SalesReportPage.tsx) — там же теперь inline-переименование и confirm()
  // перед удалением. Сайдбар — только ссылка на отчёт + drag-and-drop порядка,
  // без управляющих кнопок в принципе.

  // ── Drag-and-drop порядка (правка владельца 10.07/2, стрелки убраны 10.07/3 —
  // просьба Серёги «насрать на функционал на планшете, он не нужен там такой») ──
  // Строку можно перетащить мышью в любую позицию СВОЕГО раздела — один POST
  // {beforeId} на дроп, сервер перенумеровывает весь скоуп одним UPDATE (см.
  // .../[id]/move/route.ts, режим 2). Кнопки «вверх»/«вниз» (client-side
  // moveReport + режим direction на том же эндпоинте) полностью убраны из UI на
  // всех платформах — остаётся только DnD (сознательно НЕ работает тачем/
  // клавиатурой, решение владельца). Сам режим direction на сервере оставлен —
  // не мешает, вдруг ещё понадобится.
  // dragId — что тащим; dragOverId — строка, над которой курсор (подсветка вставки).
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  async function dropReport(draggedId: string, target: SavedReport, list: SavedReport[]) {
    const ids = list.map(x => x.id);
    const from = ids.indexOf(draggedId);
    const to = ids.indexOf(target.id);
    if (from === -1 || to === -1 || from === to) return; // кросс-раздел/дроп на себя — игнор
    // Тащим ВНИЗ — встаём ПОСЛЕ цели (beforeId = следующий за целью, null = в конец);
    // тащим ВВЕРХ — ПЕРЕД целью. Ровно так же рисуется линия-индикатор в renderReportRow.
    const beforeId = from < to ? (ids[to + 1] ?? null) : target.id;

    // Оптимистичная перестановка в кэше (кэш — общий список всех разделов; рендер
    // читает только относительный порядок внутри раздела) — сайдбар не мигает;
    // invalidate после ответа сверяет с сервером (источник правды).
    qc.setQueryData<SavedReport[]>(['saved-reports'], old => {
      if (!old) return old;
      const dragged = old.find(x => x.id === draggedId);
      if (!dragged) return old;
      const without = old.filter(x => x.id !== draggedId);
      const targetIdx = without.findIndex(x => x.id === target.id);
      if (targetIdx === -1) return old;
      without.splice(from < to ? targetIdx + 1 : targetIdx, 0, dragged);
      return without;
    });

    await fetch(`/api/saved-reports/${draggedId}/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ beforeId }),
    });
    qc.invalidateQueries({ queryKey: ['saved-reports'] });
  }

  // Задача 1572 (Серёга): «По менеджерам»/«По товарным группам» убраны из
  // сайдбара как отдельные пункты меню — фокус на «Роп монитор»/«Отчёты
  // Стаса» (общие витрины). Сами роуты/страницы/движок НЕ трогаем — прямые
  // URL (/sales/by-managers, /sales/by-product-groups) и уже сохранённые
  // отчёты (saved/[id], которые их используют как reportSlug) продолжают
  // работать как раньше, см. app/(app)/sales/*. Старт нового отчёта этих же
  // сущностей — через кнопку «Создать отчёт» ниже (CreateReportButton).

  // Пункт 3б спеки: две управляемые общие витрины, одна механика (is_shared),
  // разные разделы (shared_section). Перемещение в корзину — admin
  // (action.shared_reports.manage); раньше требовался супер-админ — операция стала
  // обратимой (корзина), планку снизили (см. app/api/saved-reports/[id]/route.ts).
  const ropMonitorShared = groupOf('rop_monitor');
  const smekalochnayaShared = groupOf('smekalochnaya');
  // «Повторные продажи» (задача 10.08): третья витрина. Секция 'repeat' в БД
  // существовала с 13.07 (ТЗ #1725), но сайдбар её не рендерил — отчёты были
  // невидимы. Миграция 176 пересобрала их на живых метриках раздела «Клиенты».
  const repeatShared = groupOf('repeat');
  const ownReports = groupOf('own');
  const canDeleteShared = isReportAdmin(user);

  // Открыт отчёт из свёрнутой группы — раскрыть её, чтобы активная строка была видна.
  useEffect(() => {
    const isHere = (list: SavedReport[]) => list.some(r => pathname === `/sales/saved/${r.id}`);
    if (isHere(smekalochnayaShared)) setOpenShared(true);
    if (isHere(repeatShared)) setOpenRepeat(true);
    if (isHere(ownReports)) setOpenFav(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname, savedReports]);

  // Направляющая линия вложенности вокруг под-группы (Роп монитор / Смекалочная / Избранное).
  const subgroupCls = 'ml-5 pl-2.5 mb-2.5 border-l border-[var(--color-sidebar-guide)]';
  // Заголовок группы (задача 2050, ревью Виктора): шеврон — СЛЕВА, вплотную к
  // тексту, виден ВСЕГДА (дисклоужер-стрелка физически привязана к тому, что
  // раскрывает — паттерн Finder/VS Code/Linear; hover-reveal 17.07 отменён —
  // индикатор состояния «свёрнуто/развёрнуто» не должен исчезать). Иконки у
  // групп убраны (декор без функции, спорили за внимание со списком отчётов),
  // капс облегчён font-bold → font-medium — лейбл группы уходит на второй план
  // и не конкурирует с заголовком раздела «Продажи».
  const subgroupLabelCls =
    'w-full flex items-center gap-1.5 px-1 py-1 text-[10px] font-medium uppercase tracking-[0.07em] text-[var(--color-sidebar-text-muted)] hover:text-[var(--color-sidebar-text)] transition-colors';
  // Цвет не задаём — lucide рисует currentColor: на hover заголовка шеврон
  // подсвечивается вместе с текстом.
  const subgroupChevronCls = 'shrink-0';

  // Активная строка — только заливка, без полоски-::before (задача 2055,
  // см. комментарий у NAV_ITEM_ACTIVE).
  const linkCls = (href: string) =>
    `flex items-start gap-1.5 py-1 px-2 my-0.5 text-[13px] leading-[1.35] rounded-[7px] relative transition-colors group ${
      pathname === href
        ? 'text-[var(--color-sidebar-active)] bg-[var(--color-sidebar-active-bg)] font-semibold'
        : 'text-[var(--color-sidebar-text)] hover:bg-[var(--color-sidebar-hover-bg)]'
    }`;

  // Одна строка отчёта в сайдбаре (ссылка + порядок drag-and-drop) — переиспользуется
  // для всех трёх списков (Роп монитор / Смекалочная / Избранное), различается только
  // правом на управление (canManage — свой отчёт или витрина, где я админ, нужно
  // только для DnD теперь) и списком своего раздела (list — позиция индикатора
  // вставки). Переименование/удаление — задача 1605, финальное решение владельца:
  // никаких кнопок в строке сайдбара, см. заголовок открытого отчёта (SalesReportPage.tsx).
  function renderReportRow(r: SavedReport, canManage: boolean, list: SavedReport[]) {
    const href = `/sales/saved/${r.id}`;
    const idx = list.findIndex(x => x.id === r.id);
    // DnD-индикатор места вставки: тащим вниз → строка встанет ПОСЛЕ подсвеченной
    // (линия снизу), вверх → ПЕРЕД (линия сверху) — та же логика beforeId в dropReport.
    const dragFromIdx = dragId ? list.findIndex(x => x.id === dragId) : -1;
    const isDropTarget = dragOverId === r.id && dragId !== null && dragId !== r.id && dragFromIdx !== -1;
    const dropIndicatorCls = isDropTarget
      ? (dragFromIdx < idx
          ? ' shadow-[inset_0_-2px_0_0_var(--color-accent)]'
          : ' shadow-[inset_0_2px_0_0_var(--color-accent)]')
      : '';
    return (
      <div
        key={r.id}
        className={`relative flex items-center gap-0.5${dropIndicatorCls}${dragId === r.id ? ' opacity-40' : ''}`}
        draggable={canManage}
        onDragStart={canManage ? e => {
          setDragId(r.id);
          e.dataTransfer.effectAllowed = 'move';
        } : undefined}
        onDragEnd={canManage ? () => { setDragId(null); setDragOverId(null); } : undefined}
        onDragOver={canManage ? e => {
          // Принимаем дроп только внутри СВОЕГО раздела (dragId есть в list)
          if (dragId && dragId !== r.id && dragFromIdx !== -1) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            if (dragOverId !== r.id) setDragOverId(r.id);
          }
        } : undefined}
        onDragLeave={canManage ? () => setDragOverId(prev => (prev === r.id ? null : prev)) : undefined}
        onDrop={canManage ? e => {
          e.preventDefault();
          if (dragId) dropReport(dragId, r, list);
          setDragId(null);
          setDragOverId(null);
        } : undefined}
      >
        {/* draggable={false} — иначе браузер тащит САМУ ссылку (нативный drag <a>),
            перебивая наш DnD строки (drag начинался бы с "призраком" URL). */}
        <Link href={href} className={`flex-1 ${linkCls(href)}`} title={r.name} draggable={false}>
          <span className="flex-1 min-w-0 break-words line-clamp-2">
            {r.name}
          </span>
        </Link>
      </div>
    );
  }

  if (collapsed) {
    return (
      <div className="flex justify-center py-1">
        <BarChart3 size={18} className="text-[var(--color-sidebar-text-muted)]" />
      </div>
    );
  }

  return (
    <div>
      {/* «Создать отчёт» переехала иконкой «+» в строку заголовка «Продажи»
          (правка Иосифа 16.07 — жирная dashed-кнопка рвала связь заголовка с
          группами отчётов). См. isSales-ветку в SidebarBody. */}

      {/* «Повторные» и «Товарная матрица» переехали в «Ещё» (правка владельца
          17.08) — блок «Продажи» остаётся витринам отчётов. */}

      {/* Роп монитор — стандартные + общие отчёты витрины rop_monitor */}
      <div className={subgroupCls}>
        <button onClick={() => setOpenStd(v => !v)} className={subgroupLabelCls}>
          <span className={subgroupChevronCls}>{openStd ? <ChevronDown size={11} /> : <ChevronRight size={11} />}</span>
          <span className="flex-1 text-left">Роп монитор</span>
        </button>
        {openStd && (
          <>
            {ropMonitorShared.length === 0 && (
              <div className="text-xs text-[var(--color-sidebar-text-muted)] py-1 px-1">
                Нет общих отчётов
              </div>
            )}
            {ropMonitorShared.map(r => renderReportRow(r, canDeleteShared, ropMonitorShared))}
          </>
        )}
      </div>

      {/* Смекалочная — общие отчёты (видны всем, сохраняет/перезаписывает админ,
          удаляет только супер-админ) */}
      {smekalochnayaShared.length > 0 && (
        <div className={subgroupCls}>
          <button onClick={() => setOpenShared(v => !v)} className={subgroupLabelCls}>
            <span className={subgroupChevronCls}>{openShared ? <ChevronDown size={11} /> : <ChevronRight size={11} />}</span>
            <span className="flex-1 text-left">Отчёты Стаса</span>
          </button>
          {openShared && smekalochnayaShared.map(r => renderReportRow(r, canDeleteShared, smekalochnayaShared))}
        </div>
      )}

      {/* Повторные продажи — общие отчёты (та же механика, что Смекалочная) */}
      {repeatShared.length > 0 && (
        <div className={subgroupCls}>
          <button onClick={() => setOpenRepeat(v => !v)} className={subgroupLabelCls}>
            <span className={subgroupChevronCls}>{openRepeat ? <ChevronDown size={11} /> : <ChevronRight size={11} />}</span>
            <span className="flex-1 text-left">Повторные продажи</span>
          </button>
          {openRepeat && repeatShared.map(r => renderReportRow(r, canDeleteShared, repeatShared))}
        </div>
      )}

      {/* Избранное — личные отчёты */}
      <div className={subgroupCls}>
        <button onClick={() => setOpenFav(v => !v)} className={subgroupLabelCls}>
          <span className={subgroupChevronCls}>{openFav ? <ChevronDown size={11} /> : <ChevronRight size={11} />}</span>
          <span className="flex-1 text-left">Избранное</span>
        </button>
        {openFav && (
          ownReports.length === 0 ? (
            <div className="text-xs text-[var(--color-sidebar-text-muted)] py-1 px-1">
              Нет сохранённых
            </div>
          ) : (
            ownReports.map(r => renderReportRow(r, true, ownReports))
          )
        )}
      </div>

    </div>
  );
}

interface NavItem {
  label: string;
  href?: string;
  icon: React.ReactNode;
  disabled?: boolean;
  isSales?: boolean;
  children?: { label: string; href: string }[];
  perm?: PermKey; // без права — пункт не показывается
  visible?: (user: SessionUser) => boolean; // произвольный гейт (когда PermKey не подходит)
}

// «Реализация» вернулась 29.09 (#8034), с #8089 — отдельный раздел первого уровня под
// «Продажи», только «Администратор». Исходно «Реализация»/«Маркетинг»/«Найм» спрятаны (Маркетинг вернулся 22.10) (правка Иосифа
// 16.07, оптимизация меню): Реализация и Найм были заглушками «Скоро», маркетинг-
// пресеты живут по прямым URL (/marketing/*) и вернутся в меню, когда попросят.
// Пункт подменю активен и на вложенных страницах (Ответы на запросы → Категории/Товары/…).
const isChildActive = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

const NAV: NavItem[] = [
  // «Мои задачи» (MY_TASKS_SPEC.md, решение владельца №10, 21.12) — отдельный пункт основного меню, первым:
  // личный вход каждого сотрудника по всем его задачам Битрикса. Пункт «Задачи» в меню самого Битрикса не трогаем.
  { label: 'Мои задачи', href: '/my', icon: <ListTodo size={18} />, perm: 'section.my_tasks' },
  { label: 'Продажи', icon: <BarChart3 size={18} />, isSales: true, perm: 'section.sales' },
  // «Реализация» (задача #8089, правка Сергея 29.09): раздел ПЕРВОГО уровня сразу
  // под «Продажи» (до «Графиков») (раньше #8034 — подгруппа внутри «Продажи»). Виден только роли
  // «Администратор» и супер-админу — та же canViewRealizations, что в layout
  // раздела (app/(app)/realizations/layout.tsx) и в /api/realizations/*.
  {
    label: 'Реализация', icon: <Truck size={18} />, visible: canViewRealizations,
    children: [
      { label: 'Ответы на запросы', href: '/realizations/responses' },
      // Каждый отчёт — отдельный пункт (задача #8126, находка 9), без вкладок-пилюль.
      { label: 'Заявки', href: '/realizations/requests' },
      { label: 'Сводка по логистам', href: '/realizations/logists' },
      { label: 'Регионы', href: '/realizations/regions' },
    ],
  },
  // «Маркетинг» вернулся в меню 22.10 (правка владельца «куда пропал? верни»; скрыт
  // 16.07 при оптимизации меню). Пункты — пресеты /marketing/*, гейт тот же, что в
  // layout раздела (section.marketing).
  {
    label: 'Маркетинг', icon: <Megaphone size={18} />, perm: 'section.marketing',
    children: Object.entries(MARKETING_PRESETS).map(([key, p]) => ({
      label: p.title,
      href: `/marketing/${key}`,
    })),
  },
  // «Графики» (задача владельца 28.07) жили здесь разделом первого уровня; 27.11 владелец
  // убрал их в «Ещё» (см. moreItems) — на их месте теперь избранные пункты «Ещё».
];

/* Содержимое сайдбара (nav + нижние секции + footer) — общее для десктопного
   <aside> и мобильного off-canvas drawer, поэтому вынесено из AppShell. */
function SidebarBody({
  collapsed, pathname, user, expanded, setExpanded, logout,
  changelogOpen, onOpenChangelog, ideasOpen, onOpenIdeas,
}: {
  collapsed: boolean;
  pathname: string;
  user: SessionUser;
  expanded: string;
  setExpanded: React.Dispatch<React.SetStateAction<string>>;
  logout: () => void;
  changelogOpen: boolean;
  onOpenChangelog: () => void;
  ideasOpen: boolean;
  onOpenIdeas: () => void;
}) {
  const salesActive = pathname.startsWith('/sales');

  // Аудит 09.09 (ai_docs/fresh_docs/ACCESS_AUDIT_2026-09-09.md): весь пункт «Ещё»
  // и его разделы — только Администратор/супер-админ (правило владельца «всё —
  // только админ; остальные — свой срез»). Это ЗЕРКАЛО FULL_ACCESS_ROLES из
  // lib/org/managerAccess.ts (hasFullManagerAccess): сам модуль тянет
  // teamRoster → analyticsDb → pg и в клиентский бандл не годится, поэтому
  // проверка повторена по полям сессии. Менять — синхронно с FULL_ACCESS_ROLES.
  // Серверные гейты — в layout.tsx каждого раздела, здесь только скрытие пункта.
  // Зеркало серверного hasFullManagerAccess (lib/org/managerAccess.ts) по полям
  // сессии — модуль серверный (тянет БД), в клиент не импортируется.
  const adminLike = user.isSuperadmin || user.roleName === 'Администратор' || isViewAllRole(user);

  // «Ещё ▸» (оптимизация 16.07): второстепенные разделы одним свёрнутым пунктом.
  // Пункты «Ещё» (задача Иосифа 10.09): каждый пункт — администратор (зеркало
  // hasFullManagerAccess, серверные гейты в layout'ах разделов) ИЛИ явное право
  // роли из «Настройки → Матрица прав» (таблица «Пункты меню „Ещё“»). Прежний
  // общий рубильник moreVisible «только админ» (аудит 09.09) снят — дефолт у
  // ролей по-прежнему закрыт, право выдаётся точечно.
  const canMore = (key: PermKey) => adminLike || hasPerm(user, key);
  // Пункт «Настройки»: section.settings → весь раздел; иначе руководителю логистики — сразу на
  // «Звонки логистов» (21.12: страница переехала из «Ещё» в настройки, а section.settings у него нет;
  // settings/layout.tsx пускает его только на этот адрес).
  const settingsHref = hasPerm(user, 'section.settings') ? '/settings'
    : canSeeLogistCalls(user) ? '/settings/logist-calls' : null;
  const moreItems = [
    // «ССП: план и факт» (задача владельца 10.10; до 10.10 — «ССП тест») — декомпозиция
    // года против факта; то же право, что у «Декомпозиции» (данные те же). Первым в
    // списке, перед «Дашбордом» (правка владельца 10.10).
    { href: '/ssp-test', label: 'ССП: план и факт', icon: <Target size={18} />, ok: canMore('section.decomposition') },
    // «Дашборд тест» (задача владельца 08.10) — черновик дашборда директора по
    // продажам; первым в списке, пока раздел дорабатывается.
    { href: '/dashboard-test', label: 'Дашборд', icon: <LayoutDashboard size={18} />, ok: canMore('section.dashboard_test') },
    // «Графики» — из основного меню в «Ещё» (правка владельца 27.11). Гейт прежний: только
    // право section.charts, без админского обхода canMore.
    { href: '/charts', label: 'Графики', icon: <LineChart size={18} />, ok: hasPerm(user, 'section.charts') },
    // «Повторные» и «Товарная матрица» — из блока «Продажи» (правка владельца 17.08:
    // «убери эти пункты в Ещё»). «Повторные» строже остальных: супер-админ или
    // явное право (роль «Администратор» без джокера пункт не видит — как до 10.09).
    { href: '/sales/repeat', label: 'Повторные', icon: <Repeat2 size={18} />, ok: hasPerm(user, 'section.repeat') },
    { href: '/sales/product-matrix', label: 'Товарная матрица', icon: <Grid3x3 size={18} />, ok: canMore('section.product_matrix') },
    // «Матрица переходов» (задача владельца 10.09) — факт «отгружено X → следующим
    // Y» в срезе фильтров отчёта и по менеджеру; переехала сюда из блока «Продажи»
    // по правке владельца, рядом с вероятностной «Товарной матрицей».
    { href: '/sales/transition-matrix', label: 'Матрица переходов', icon: <Grid3x3 size={18} />, ok: canMore('section.transition_matrix') },
    // «Вход и хвост» (задача владельца 19.10) — с каких сделок клиенты заходят и
    // какую выручку приносят потом; «что будет, если такие сделки убрать».
    { href: '/sales/client-tail', label: 'Вход и хвост', icon: <Waypoints size={18} />, ok: canMore('section.client_tail') },
    // «Что предложить» (правка владельца 22.10) — ручные приоритеты кросс-селла,
    // переехали сюда из «Настроек»; право section.cross_sell в «Матрице прав».
    { href: '/cross-sell', label: 'Что предложить', icon: <Lightbulb size={18} />, ok: canMore('section.cross_sell') },
    // «Канбан повторных продаж» (решения владельца 20.10) — пул заказчиков по ступеням,
    // окно 22 дня, стадии повторной воронки, разбор отказов (REPEAT_KANBAN_SPEC.md).
    { href: '/repeat-kanban', label: 'Канбан повторных', icon: <Columns3 size={18} />, ok: canMore('section.repeat_kanban') },
    // «Канбан больших чеков» (решения владельца 18.11) — задачи проектов больших сделок (≥150 тыс.)
    // общей сеткой колонок; то же право, что у повторки (BIG_DEALS_KANBAN_SPEC.md).
    { href: '/big-deals-kanban', label: 'Канбан больших чеков', icon: <Columns3 size={18} />, ok: canMore('section.repeat_kanban') },
    // «Канбан логиста» — запросы менеджеров логистам (supply / cheaper), LOGIST_REQUESTS_SPEC.md;
    // с 19.11 заменил прототип на заявках 1С. Право — section.logist_kanban (роль «Логист»).
    { href: '/logist-kanban', label: 'Канбан логиста', icon: <Columns3 size={18} />, ok: canMore('section.logist_kanban') },
    // «Задачник» (TASKER_SPEC.md, 23.11) — задачи РОПа менеджеру с автозамером + обучения.
    { href: '/tasker', label: 'Задачник', icon: <ListChecks size={18} />, ok: canMore('section.tasker') },
    // «Карта показателей» (задача владельца 23.11) — дерево связанных показателей с весами.
    { href: '/metric-map', label: 'Карта показателей', icon: <GitFork size={18} />, ok: canMore('section.metric_map') },
    // «Большой брат» (BIG_BROTHER_SPEC.md, 25.11) — журнал активности; директор и выше или явное право.
    { href: '/big-brother', label: 'Большой брат', icon: <Eye size={18} />, ok: canViewBigBrother(user) },
    // Чаты по сделкам (задача владельца 20.07) — переписки РОПа с менеджерами через
    // бота «Аналитик»; гейт по действию, не по section.* (право включается ролям).
    { href: '/chats', label: 'Чаты', icon: <MessageCircle size={18} />, ok: canMore('action.deal_chats') },
    // «Рейтинг»: состав строк режется по зоне ответственности на сервере (/api/rating).
    { href: '/rating', label: 'Рейтинг', icon: <Trophy size={18} />, ok: canMore('section.rating') },
    // «Разгрузка отделов» (задача 2635) — инструмент директора по продажам;
    // право по паттерну section.settings: только супер-админ + роли, которым
    // ключ выдан явно в настройках.
    { href: '/offload', label: 'Разгрузка отделов', icon: <PackageOpen size={18} />, ok: canMore('section.offload') },
    // Спец-отчёт «Данные по годам» (понедельный, год к году; решения владельца
    // 28.08 в BACKLOG) — закрытый раздел по паттерну offload.
    { href: '/year-weekly', label: 'Данные по годам', icon: <CalendarRange size={18} />, ok: canMore('section.year_weekly') },
    // «Карта объектов» (задача владельца 21.09) — куда возили: адреса доставки
    // сделок точками на карте, стандартные фильтры и дрилл в карточку сделки.
    { href: '/map', label: 'Карта объектов', icon: <Map size={18} />, ok: canMore('section.map') },
    // «Сотрудники» (задача 2654) — реестр: стаж + история переименований логина;
    // закрытый раздел по паттерну section.offload (только супер-админ + роли).
    { href: '/employees', label: 'Сотрудники', icon: <Users size={18} />, ok: canMore('section.employees') || canMore('section.employees_edit') },
    // «Презентация» (ТЗ владельца 11.08) — слайды еженедельного собрания;
    // закрытый раздел по паттерну section.offload (только супер-админ + роли).
    { href: '/presentation', label: 'Презентация', icon: <Presentation size={18} />, ok: canMore('section.presentation') },
    // «Телевизоры» (ТЗ владельца 07.09) — ТВ-дашборды отделов; закрытый раздел
    // по паттерну section.offload. Публичная страница телевизора — /tv (без сессии).
    { href: '/screens', label: 'Телевизоры', icon: <Tv size={18} />, ok: canMore('section.tv') },
    // «Канбан РОПа» (пилот, задача #9625) — скрытый раздел только на чтение; пункт виден
    // ТОЛЬКО при личном ключе (hasRopKanbanPilot), админ/супер-админ без него — не видят.
    // С 01.12 пункт открывает и ключ «Висяков» (hasRopStale: section.rop_stale или супер-админ) — директорам/владельцу.
    { href: '/rop-kanban', label: hasRopKanbanPilot(user) ? 'Канбан РОПа (пилот)' : 'Висяк монитор', icon: <LayoutGrid size={18} />, ok: hasRopKanbanPilot(user) || hasRopStale(user) },
    { href: '/summary', label: 'Сводная', icon: <Gauge size={18} />, ok: canMore('section.summary') },
    { href: '/plans', label: 'Планы', icon: <ClipboardList size={18} />, ok: canMore('section.plans') },
    { href: '/decomposition', label: 'Декомпозиция', icon: <Network size={18} />, ok: canMore('section.decomposition') },
    { href: '/metrics', label: 'Метрики', icon: <BarChart2 size={18} />, ok: canMore('section.metrics') },
    { href: '/widget-constructor', label: 'Виджеты', icon: <Smartphone size={18} />, ok: canMore('section.widget_constructor') },
    // «Модули» (ТЗ владельца 13.10) — превью модулей для встраивания в Битрикс
    // (первый — «Карточка клиента»): админ ИЛИ явное право роли.
    { href: '/modules', label: 'Модули', icon: <Puzzle size={18} />, ok: canMore('section.modules') },
    // «Источники» (задача владельца 22.10) — структура маркетинговых источников: группировки
    // и группы, по которым строится «Маркетинг → Общий отчёт».
    { href: '/marketing-sources', label: 'Источники', icon: <Tags size={18} />, ok: canMore('section.marketing_sources') },
    // «Товары КЦ: соответствия» (задача владельца 09.12) — категория КЦ → группы товаров, на них
    // считается метрика «Товары КЦ в сделке».
    { href: '/kc-goods-map', label: 'Товары КЦ', icon: <PackageCheck size={18} />, ok: canMore('section.kc_goods_map') },
    // «Снять с продажи» (задача #6260, санкция Серёги 11.09) — ручная очистка
    // sold_at ошибочно проданной сделки. Гейт по действию (как «Чаты»), не по
    // section.*: директор и выше, РОПу право не выдаётся по умолчанию.
    // «Увольнятор» (задача владельца 24.11) — всё, что на аккаунте уходящего сотрудника, → кому и что
    // сделать → «Готово», дальше фоном (сделки — только БП 171). Админ/Директор/суперадмин, без матрицы прав.
    { href: '/dismissal', label: 'Увольнятор', icon: <UserX size={18} />, ok: canUseDismissal(user) },
    { href: '/sales/unsell-deal', label: 'Снять с продажи', icon: <RotateCcw size={18} />, ok: canMore('action.deals.unsell') },
  ].filter(i => i.ok);
  const moreActive = moreItems.some(i => pathname.startsWith(i.href));

  // Избранное «Ещё» (задача владельца 27.11): звёздочка у пункта «Ещё» → пункт дублируется в
  // основное меню на место бывших «Графиков». Список и порядок — на аккаунте (navFavorites.ts).
  // Без прав пункт не рисуется (берём только из moreItems), но в сохранённом списке остаётся.
  const fav = useNavFavorites();
  const favItems = (fav.favorites ?? [])
    .map(h => moreItems.find(i => i.href === h))
    .filter((i): i is (typeof moreItems)[number] => !!i);
  const favActive = favItems.some(i => pathname.startsWith(i.href));
  // Режим «Изменить порядок» (стрелки ↑↓) — для тача, где HTML5-drag не работает; на десктопе
  // строки избранного ещё и перетаскиваются мышью.
  const [favReorder, setFavReorder] = useState(false);
  const [favDrag, setFavDrag] = useState<string | null>(null);
  const [favDragOver, setFavDragOver] = useState<string | null>(null);
  useEffect(() => { if (favItems.length < 2) setFavReorder(false); }, [favItems.length]);
  const moveFav = (from: number, to: number) => {
    if (to < 0 || to >= favItems.length || from === to) return;
    const order = favItems.map(i => i.href);
    const [x] = order.splice(from, 1);
    order.splice(to, 0, x);
    fav.reorderVisible(order);
  };

  // Авто-раскрытие, когда пользователь В одном из спрятанных разделов — активный
  // пункт не должен быть невидимым (и при навигации туда извне, поэтому effect,
  // а не только начальное значение). Закрыть руками можно в любой момент.
  // Раздел из избранного виден в основном меню — «Ещё» ради него не раскрываем
  // (ждём загрузки избранного, иначе раскрыли бы до того, как узнали).
  const favLoaded = fav.favorites !== undefined;
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => {
    if (favLoaded && moreActive && !favActive) setMoreOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname, favLoaded]);
  // Список «Ещё» теперь прокручивается сам (07.10, #8857) — значит, активный пункт
  // из нижней части списка может оказаться за краем. Доводим его в видимую область
  // при раскрытии и при переходе: тот же принцип, что у лент вкладок (CLAUDE.md,
  // правило 12). block: 'nearest' — если пункт и так виден, ничего не двигается.
  const moreListRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!moreOpen) return;
    moreListRef.current
      ?.querySelector<HTMLElement>('[data-more-active="true"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [moreOpen, pathname]);
  // «Что изменилось?» — пункт внизу сайдбара (задача владельца, макет
  // changelog-notifications-mock.html): доступен всем, независимо от ролей/прав.
  const { data: changelogData } = useChangelogQuery();
  const unreadCount = changelogData?.unreadCount ?? 0;

  // Хотфикс 10.07/3 (баг-репорт владельца «точно не работает драг энд дроп
  // порядка отчётов»): причина — этот <nav> скроллируемый (overflow-y-auto), а
  // при заметном количестве строк (витрины Роп монитор/Отчёты Стаса + личное
  // Избранное) нижние строки списка частично/полностью ОБРЕЗАНЫ границей
  // скролла. Курсор при drop визуально ещё «над» строкой, но фактическая точка
  // за пределами видимой/hit-testable области nav — там браузер видит уже
  // СЛЕДУЮЩИЙ блок сайдбара (Сводная/Метрики и т.п.), preventDefault для
  // валидной цели не вызывается, drop молча не срабатывает (подтверждено
  // репродукцией в браузере — воспроизвести/починить, WORKLOG 10.07). Фикс —
  // автоскролл nav у верхнего/нижнего края во время drag (та же логика, что у
  // любого DnD-списка длиннее вьюпорта): dragover бывает только во время
  // активного HTML5-драга, поэтому условие на dragId не нужно — событие само по
  // себе означает «идёт перетаскивание».
  const navRef = useRef<HTMLElement | null>(null);
  const navAutoScrollEdge = 48; // px от края nav, где начинается автоскролл
  const navAutoScrollStep = 16; // px за один dragover (событие бьётся часто — плавно)
  function handleNavDragOverAutoScroll(e: React.DragEvent<HTMLElement>) {
    const el = navRef.current;
    if (!el) return;
    // getBoundingClientRect ЗДЕСЬ — не позиционирование поповера (правило 4/
    // scripts/check-responsive.mjs его не различает, ловит по имени метода): это
    // граница viewport'а самого скроллируемого nav для авто-скролла во время
    // drag. Осознанно добавлено в baseline (--update-baseline), см. WORKLOG
    // 10.07 и коммит фикса DnD.
    const rect = el.getBoundingClientRect();
    if (e.clientY < rect.top + navAutoScrollEdge) {
      el.scrollTop = Math.max(0, el.scrollTop - navAutoScrollStep);
    } else if (e.clientY > rect.bottom - navAutoScrollEdge) {
      el.scrollTop = Math.min(el.scrollHeight - el.clientHeight, el.scrollTop + navAutoScrollStep);
    }
  }

  // Флайаут свёрнутой рельсы (баг kulikov 07.10): в свёрнутом режиме список
  // раздела («Продажи» — отчёты, «Реализация» — item.children) раньше не рисовался
  // вовсе (`!collapsed && expanded === …`), клик по иконке ничего не делал. Теперь
  // клик открывает Radix-поповер справа от иконки с ТЕМ ЖЕ списком. Открыт максимум
  // один флайаут; закрывается по переходу (pathname), по клику на ссылку внутри,
  // при разворачивании рельсы. Esc/клик вне/стрелки/фокус — штатно у Radix.
  // «Маркетинг»: после пресетов — свои сохранённые отчёты по источникам (14090), без права на «Продажи».
  const { data: savedForNav = [] } = useSavedReports();
  const ownMarketing = ownMarketingReports(savedForNav, user.login);
  const nav = NAV.map(item => (item.perm === 'section.marketing' && ownMarketing.length > 0
    ? { ...item, children: [...(item.children ?? []), ...ownMarketing.map(r => ({ label: r.name, href: `/marketing/saved/${r.id}` }))] }
    : item));

  const [flyout, setFlyout] = useState('');
  useEffect(() => { setFlyout(''); }, [pathname, collapsed]);
  const closeOnLink = (e: React.MouseEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest('a')) setFlyout('');
  };
  const FLYOUT_CLS = 'w-64 p-2 max-h-[min(80vh,640px)]';

  return (
    <>
          {/* Nav */}
          {/* min-h-36 — нижняя граница верхнего меню (07.10, #8857): раньше её не было,
              и раскрытый блок «Ещё» (17 пунктов, сам не прокручивался) сжимал это меню
              до 16px паддингов, а на окнах ниже ~930px ещё и выталкивал строку
              пользователя за экран. Теперь при нехватке высоты уступает список «Ещё»
              (у него своя прокрутка, см. ниже), а «Продажи / Реализация / Графики»
              остаются видны. Когда места хватает, раскладка прежняя. */}
          <nav ref={navRef} onDragOver={handleNavDragOverAutoScroll} className="flex-1 min-h-36 overflow-y-auto py-2 px-2">
            {nav.filter(item => (!item.perm || hasPerm(user, item.perm)) && (!item.visible || item.visible(user))).map(item => (
              <div key={item.label}>
                {item.disabled ? (
                  <RailTooltip collapsed={collapsed} label={`${item.label} · скоро`}>
                    <div className={`${navItemBase(collapsed)} cursor-not-allowed`}>
                      <span className="mt-px text-[var(--color-sidebar-guide)]">{item.icon}</span>
                      {!collapsed && (
                        <span className="flex-1 min-w-0 break-words line-clamp-2 text-[var(--color-sidebar-text-muted)]">
                          {item.label}
                        </span>
                      )}
                      {!collapsed && (
                        <span className="ml-auto mt-px shrink-0 text-[10px] font-semibold text-[var(--color-sidebar-text-muted)] bg-[var(--color-bg)] border border-[var(--color-sidebar-border)] rounded-full px-2 py-0.5">
                          Скоро
                        </span>
                      )}
                    </div>
                  </RailTooltip>
                ) : item.isSales ? (
                  <>
                    {/* Ряд заголовка раздела (задача 2050, ревью Виктора, «сделай
                        красиво»): шеврон — ПЕРВЫМ, слева от иконки и текста
                        (дисклоужер-паттерн Finder/Xcode: стрелка стоит у того, что
                        раскрывает, а не болтается у правого края — правый край
                        освобождён). «+» — ghost-иконка справа, на десктопе видна
                        только при наведении на строку (row-reveal, см. globals.css:
                        НЕ .hover-reveal — тот раскрывается hover'ом ВСЕГО сайдбара
                        через .group на <aside>); на таче видна всегда (правило
                        CLAUDE.md №5). В свёрнутой рельсе — только иконка раздела. */}
                    <div className="row-reveal flex items-center">
                      {collapsed ? (
                        <Popover
                          side="right" align="start" sideOffset={8}
                          open={flyout === item.label}
                          onOpenChange={o => setFlyout(o ? item.label : '')}
                          tooltip={item.label}
                          className={FLYOUT_CLS}
                          trigger={
                            <button
                              type="button"
                              aria-label={item.label}
                              className={`w-full ${navItemBase(true)} ${salesActive ? NAV_ITEM_ACTIVE : NAV_ITEM_INACTIVE}`}
                            >
                              <span className={navIconCls(salesActive)}>{item.icon}</span>
                            </button>
                          }
                        >
                          <div onClick={closeOnLink}>
                            <SalesSidebarSection collapsed={false} pathname={pathname} user={user} />
                          </div>
                        </Popover>
                      ) : (
                      // Встреча владельца 17.12: «Продажи» открывает страницу со списком отчётов (/sales) одним
                      // нажатием; раскрытие списка в меню — только шевроном (отдельная кнопка вне ссылки).
                      <div className={`flex-1 min-w-0 !items-center !py-0 !pl-0 ${navItemBase(false)} ${salesActive ? NAV_ITEM_ACTIVE : NAV_ITEM_INACTIVE}`}>
                        <button
                          type="button"
                          onClick={() => setExpanded(v => v === item.label ? '' : item.label)}
                          aria-label={expanded === item.label ? 'Свернуть список отчётов' : 'Развернуть список отчётов'}
                          aria-expanded={expanded === item.label}
                          className="tap-target shrink-0 self-stretch -mr-2 pl-2.5 pr-1 flex items-center text-[var(--color-sidebar-text-muted)] hover:text-[var(--color-sidebar-active)]"
                        >
                          {expanded === item.label ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        </button>
                        <Link href="/sales" className="flex-1 min-w-0 flex items-start gap-3 py-2">
                          <span className={navIconCls(salesActive)}>{item.icon}</span>
                          <span className="flex-1 min-w-0 break-words line-clamp-2 text-left">{item.label}</span>
                        </Link>
                      </div>
                      )}
                      {!collapsed && (
                        <CreateReportButton
                          label=""
                          iconSize={16}
                          title="Создать отчёт"
                          className="row-reveal-item tap-target flex shrink-0 mr-2 ml-0.5 p-1 rounded-md text-[var(--color-sidebar-text-muted)] hover:text-[var(--color-sidebar-active)] hover:bg-[var(--color-sidebar-active-bg)] transition-colors"
                        />
                      )}
                    </div>
                    {!collapsed && expanded === item.label && (
                      <div className="py-1">
                        <SalesSidebarSection collapsed={collapsed} pathname={pathname} user={user} />
                      </div>
                    )}
                  </>
                ) : item.children ? (
                  <>
                    {collapsed ? (
                      <Popover
                        side="right" align="start" sideOffset={8}
                        open={flyout === item.label}
                        onOpenChange={o => setFlyout(o ? item.label : '')}
                        tooltip={item.label}
                        className={FLYOUT_CLS}
                        trigger={
                          <button
                            type="button"
                            aria-label={item.label}
                            className={`w-full ${navItemBase(true)} ${item.children.some(c => isChildActive(pathname, c.href)) ? NAV_ITEM_ACTIVE : NAV_ITEM_INACTIVE}`}
                          >
                            <span className={navIconCls(item.children.some(c => isChildActive(pathname, c.href)))}>{item.icon}</span>
                          </button>
                        }
                      >
                        <div onClick={closeOnLink}>
                          <div className="px-2 pt-1 pb-1.5 text-[10px] font-medium uppercase tracking-[0.07em] text-[var(--color-sidebar-text-muted)]">{item.label}</div>
                          {item.children.map(child => {
                            const active = isChildActive(pathname, child.href);
                            return (
                              <Link
                                key={child.href}
                                href={child.href}
                                className={`flex items-start gap-1.5 py-1.5 px-2 my-0.5 text-[13px] leading-[1.35] rounded-[7px] relative transition-colors ${
                                  active
                                    ? 'text-[var(--color-sidebar-active)] bg-[var(--color-sidebar-active-bg)] font-semibold'
                                    : 'text-[var(--color-sidebar-text)] hover:bg-[var(--color-sidebar-hover-bg)]'
                                }`}
                              >
                                <span className="flex-1 min-w-0 break-words line-clamp-2">{child.label}</span>
                              </Link>
                            );
                          })}
                        </div>
                      </Popover>
                    ) : (
                      <RailTooltip collapsed={collapsed} label={item.label}>
                      <button
                        onClick={() => setExpanded(v => v === item.label ? '' : item.label)}
                        className={`w-full ${navItemBase(collapsed)} ${item.children.some(c => isChildActive(pathname, c.href)) ? NAV_ITEM_ACTIVE : NAV_ITEM_INACTIVE}`}
                      >
                        {/* Шеврон слева, как у «Продажи» (дисклоужер-паттерн) */}
                        {!collapsed && (expanded === item.label
                          ? <ChevronDown size={14} className="text-[var(--color-sidebar-text-muted)] mt-[3px] shrink-0 -mr-1" />
                          : <ChevronRight size={14} className="text-[var(--color-sidebar-text-muted)] mt-[3px] shrink-0 -mr-1" />)}
                        <span className={navIconCls(item.children.some(c => isChildActive(pathname, c.href)))}>{item.icon}</span>
                        {!collapsed && <span className="flex-1 min-w-0 break-words line-clamp-2 text-left">{item.label}</span>}
                      </button>
                    </RailTooltip>
                    )}
                    {!collapsed && expanded === item.label && (
                      <div className="ml-5 pl-2.5 mb-2.5 border-l border-[var(--color-sidebar-guide)]">
                        {item.children.map(child => {
                          const active = isChildActive(pathname, child.href);
                          return (
                            <Link
                              key={child.href}
                              href={child.href}
                              className={`flex items-start gap-1.5 py-1 px-2 my-0.5 text-[13px] leading-[1.35] rounded-[7px] relative transition-colors ${
                                active
                                  ? 'text-[var(--color-sidebar-active)] bg-[var(--color-sidebar-active-bg)] font-semibold'
                                  : 'text-[var(--color-sidebar-text)] hover:bg-[var(--color-sidebar-hover-bg)]'
                              }`}
                            >
                              <span className="flex-1 min-w-0 break-words line-clamp-2">{child.label}</span>
                            </Link>
                          );
                        })}
                      </div>
                    )}
                  </>
                ) : (
                  <RailTooltip collapsed={collapsed} label={item.label}>
                    <Link
                      href={item.href!}
                      className={`${navItemBase(collapsed)} ${pathname === item.href ? NAV_ITEM_ACTIVE : NAV_ITEM_INACTIVE}`}
                    >
                      <span className={navIconCls(pathname === item.href)}>{item.icon}</span>
                      {!collapsed && <span className="flex-1 min-w-0 break-words line-clamp-2">{item.label}</span>}
                    </Link>
                  </RailTooltip>
                )}
              </div>
            ))}
            {favItems.length > 0 && (
              <div>
                {favItems.map((fi, idx) => {
                  const active = pathname.startsWith(fi.href);
                  const dragFrom = favDrag ? favItems.findIndex(x => x.href === favDrag) : -1;
                  const isDropTarget = favDragOver === fi.href && favDrag !== null && favDrag !== fi.href && dragFrom !== -1;
                  const dropCls = isDropTarget
                    ? (dragFrom < idx ? ' shadow-[inset_0_-2px_0_0_var(--color-accent)]' : ' shadow-[inset_0_2px_0_0_var(--color-accent)]')
                    : '';
                  return (
                    <div
                      key={fi.href}
                      data-fav-href={fi.href}
                      className={`rounded-[10px]${dropCls}${favDrag === fi.href ? ' opacity-40' : ''}`}
                      draggable={!favReorder}
                      onDragStart={e => { setFavDrag(fi.href); e.dataTransfer.effectAllowed = 'move'; }}
                      onDragEnd={() => { setFavDrag(null); setFavDragOver(null); }}
                      onDragOver={e => {
                        if (favDrag && favDrag !== fi.href && dragFrom !== -1) {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = 'move';
                          if (favDragOver !== fi.href) setFavDragOver(fi.href);
                        }
                      }}
                      onDragLeave={() => setFavDragOver(p => (p === fi.href ? null : p))}
                      onDrop={e => {
                        e.preventDefault();
                        if (favDrag && dragFrom !== -1) moveFav(dragFrom, idx);
                        setFavDrag(null);
                        setFavDragOver(null);
                      }}
                    >
                      {favReorder && !collapsed ? (
                        <div className={`${navItemBase(false)} !items-center !py-1 ${NAV_ITEM_INACTIVE}`}>
                          <span className={navIconCls(false)}>{fi.icon}</span>
                          <span className="flex-1 min-w-0 break-words line-clamp-2">{fi.label}</span>
                          <button
                            type="button"
                            onClick={() => moveFav(idx, idx - 1)}
                            disabled={idx === 0}
                            aria-label={`Поднять «${fi.label}»`}
                            className="tap-target shrink-0 w-7 h-7 flex items-center justify-center rounded-md text-[var(--color-sidebar-text-muted)] hover:text-[var(--color-sidebar-active)] hover:bg-[var(--color-sidebar-hover-bg)] disabled:opacity-30 disabled:pointer-events-none"
                          >
                            <ArrowUp size={15} />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveFav(idx, idx + 1)}
                            disabled={idx === favItems.length - 1}
                            aria-label={`Опустить «${fi.label}»`}
                            className="tap-target shrink-0 w-7 h-7 flex items-center justify-center rounded-md text-[var(--color-sidebar-text-muted)] hover:text-[var(--color-sidebar-active)] hover:bg-[var(--color-sidebar-hover-bg)] disabled:opacity-30 disabled:pointer-events-none"
                          >
                            <ArrowDown size={15} />
                          </button>
                        </div>
                      ) : (
                        <RailTooltip collapsed={collapsed} label={fi.label}>
                          {/* draggable={false} — иначе браузер тащит саму ссылку вместо строки (как у отчётов). */}
                          <Link
                            href={fi.href}
                            draggable={false}
                            className={`${navItemBase(collapsed)} ${active ? NAV_ITEM_ACTIVE : NAV_ITEM_INACTIVE}`}
                          >
                            <span className={navIconCls(active)}>{fi.icon}</span>
                            {!collapsed && <span className="flex-1 min-w-0 break-words line-clamp-2">{fi.label}</span>}
                          </Link>
                        </RailTooltip>
                      )}
                    </div>
                  );
                })}
                {favReorder && !collapsed && (
                  <div className="flex justify-end px-1 pt-1">
                    <button
                      type="button"
                      onClick={() => setFavReorder(false)}
                      className="min-h-11 px-4 rounded-[10px] text-[13px] font-semibold text-[var(--color-sidebar-active)] bg-[var(--color-sidebar-active-bg)] hover:opacity-90"
                    >
                      Готово
                    </button>
                  </div>
                )}
              </div>
            )}
          </nav>

          {/* ── Нижняя зона (оптимизация 16.07, задача Иосифа «без вертикального
              скролла»): Сводная/Планы/Декомпозиция/Метрики свёрнуты в «Ещё ▸»
              (авто-раскрыт, когда открыт один из его разделов), видимыми остались
              только «Настройки» и «Что изменилось?». «Идеи и планы» переехали
              кнопкой в шапку панели ченджлога, «Корзина» — в ЛК. */}
          {/* Аудит 09.09: блок показываем, если есть «Ещё» (только админам) или «Настройки». */}
          {(moreItems.length > 0 || settingsHref) && (
            <div className="flex flex-col min-h-0 border-t border-[var(--color-sidebar-border)] pt-1 px-2">
              {moreItems.length > 0 && (
                <>
                  <RailTooltip collapsed={collapsed} label="Ещё">
                    <button
                      type="button"
                      onClick={() => setMoreOpen(v => !v)}
                      className={`w-full ${navItemBase(collapsed)} ${moreActive && !favActive && !moreOpen ? NAV_ITEM_ACTIVE : NAV_ITEM_INACTIVE}`}
                    >
                      <span className={navIconCls(moreActive && !favActive && !moreOpen)}><LayoutGrid size={18} /></span>
                      {!collapsed && <>
                        <span className="flex-1 min-w-0 text-left">Ещё</span>
                        <ChevronRight
                          size={14}
                          className={`text-[var(--color-sidebar-text-muted)] mt-[3px] shrink-0 transition-transform duration-200 ${moreOpen ? 'rotate-90' : ''}`}
                        />
                      </>}
                    </button>
                  </RailTooltip>
                  {/* Список «Ещё» прокручивается сам (07.10, #8857): min-h-0 разрешает ему
                      сжиматься внутри колонки, кнопка «Ещё» и «Настройки» при этом не
                      сжимаются. Когда всё помещается, прокрутки нет и вид прежний. */}
                  {moreOpen && (
                    <div ref={moreListRef} className="min-h-0 overflow-y-auto overscroll-contain">
                      {/* Порядок избранного на таче — стрелками ↑↓ прямо в основном меню. */}
                      {!collapsed && favItems.length >= 2 && (
                        <button
                          type="button"
                          onClick={() => {
                            setFavReorder(v => !v);
                            navRef.current?.querySelector('[data-fav-href]')?.scrollIntoView({ block: 'nearest' });
                          }}
                          aria-pressed={favReorder}
                          className={`ml-5 mr-1 my-0.5 min-h-11 sm:min-h-8 flex items-center gap-2 px-2.5 rounded-[10px] text-left text-[12px] transition-colors ${
                            favReorder
                              ? 'text-[var(--color-sidebar-active)] bg-[var(--color-sidebar-active-bg)]'
                              : 'text-[var(--color-sidebar-text-muted)] hover:text-[var(--color-sidebar-active)] hover:bg-[var(--color-sidebar-hover-bg)]'
                          }`}
                        >
                          <ArrowUpDown size={14} className="shrink-0" />
                          Порядок избранного
                        </button>
                      )}
                      {moreItems.map(mi => {
                        const active = pathname.startsWith(mi.href);
                        if (!collapsed) {
                          const isFav = fav.isFavorite(mi.href);
                          const tip = isFav ? 'Убрать из избранного' : 'Добавить в избранное';
                          return (
                            <div key={mi.href} className="flex items-center">
                              {/* Звезда видна всегда (не hover-only, правило 5) и стоит вне ссылки —
                                  клик по ней не уводит в раздел. Занимает прежний отступ ml-4. */}
                              <Tooltip content={tip} side="top">
                                <button
                                  type="button"
                                  onClick={() => fav.toggle(mi.href)}
                                  aria-label={tip}
                                  aria-pressed={isFav}
                                  disabled={!favLoaded}
                                  className={`tap-target shrink-0 ml-1 w-4 h-4 flex items-center justify-center transition-colors ${
                                    isFav
                                      ? 'text-[var(--color-sidebar-active)]'
                                      : 'text-[var(--color-sidebar-text-muted)] opacity-50 hover:opacity-100 hover:text-[var(--color-sidebar-active)]'
                                  }`}
                                >
                                  <Star size={13} fill={isFav ? 'currentColor' : 'none'} />
                                </button>
                              </Tooltip>
                              <Link
                                href={mi.href}
                                data-more-active={active ? 'true' : undefined}
                                className={`flex-1 min-w-0 ${navItemBase(false)} !ml-0 ${active ? NAV_ITEM_ACTIVE : NAV_ITEM_INACTIVE}`}
                              >
                                <span className={navIconCls(active)}>{mi.icon}</span>
                                <span className="flex-1 min-w-0 break-words line-clamp-2">{mi.label}</span>
                              </Link>
                            </div>
                          );
                        }
                        return (
                          <RailTooltip key={mi.href} collapsed={collapsed} label={mi.label}>
                            <Link
                              href={mi.href}
                              data-more-active={active ? 'true' : undefined}
                              className={`${navItemBase(collapsed)} ${collapsed ? '' : 'ml-4'} ${active ? NAV_ITEM_ACTIVE : NAV_ITEM_INACTIVE}`}
                            >
                              <span className={navIconCls(active)}>{mi.icon}</span>
                              {!collapsed && <span className="flex-1 min-w-0 break-words line-clamp-2">{mi.label}</span>}
                            </Link>
                          </RailTooltip>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
              {settingsHref && (
                <RailTooltip collapsed={collapsed} label="Настройки">
                  <Link
                    href={settingsHref}
                    className={`${navItemBase(collapsed)} ${pathname.startsWith('/settings') ? NAV_ITEM_ACTIVE : NAV_ITEM_INACTIVE}`}
                  >
                    <span className={navIconCls(pathname.startsWith('/settings'))}><Settings size={18} /></span>
                    {!collapsed && <span className="flex-1 min-w-0 break-words line-clamp-2">Настройки</span>}
                  </Link>
                </RailTooltip>
              )}
            </div>
          )}

          {/* «Что изменилось?» — ченджлог, виден всем независимо от прав (п.4 задачи).
              «Есть идея?» — снова ОТДЕЛЬНЫЙ пункт рядом (правка владельца 11.08:
              «перемести в основное меню рядом со Что изменилось»). С 16.07 она жила
              только кнопкой в шапке панели ченджлога — чтобы предложить идею, надо
              было сначала догадаться открыть ченджлог; кнопка в шапке оставлена,
              оба входа ведут в одну IdeasPanel. */}
          <div className="pb-1 px-2">
            <RailTooltip collapsed={collapsed} label="Есть идея?">
              <button
                type="button"
                onClick={onOpenIdeas}
                className={`w-full ${navItemBase(collapsed)} ${ideasOpen ? NAV_ITEM_ACTIVE : NAV_ITEM_INACTIVE}`}
              >
                <span className={navIconCls(ideasOpen)}><Lightbulb size={18} /></span>
                {!collapsed && (
                  <span className="flex-1 min-w-0 break-words line-clamp-2 text-left">Есть идея?</span>
                )}
              </button>
            </RailTooltip>
            <RailTooltip
              collapsed={collapsed}
              label={unreadCount > 0 ? `Что изменилось? · ${unreadCount > 99 ? '99+' : unreadCount}` : 'Что изменилось?'}
            >
              <button
                type="button"
                onClick={onOpenChangelog}
                className={`w-full ${navItemBase(collapsed)} ${changelogOpen ? NAV_ITEM_ACTIVE : NAV_ITEM_INACTIVE}`}
              >
                <span className={navIconCls(changelogOpen)}><Bell size={18} /></span>
                {!collapsed && (
                  <span className="flex-1 min-w-0 break-words line-clamp-2 text-left">Что изменилось?</span>
                )}
                {!collapsed && unreadCount > 0 && (
                  <span className="ml-auto mt-px shrink-0 min-w-[18px] h-[18px] px-1.5 rounded-full bg-[var(--color-negative)] text-[var(--color-text-inverse)] text-[10.5px] font-bold flex items-center justify-center shadow-[0_0_0_2px_var(--color-sidebar-bg)] leading-none">
                    {unreadCount > 99 ? '99+' : unreadCount}
                  </span>
                )}
              </button>
            </RailTooltip>
          </div>

          {/* Footer: карточка юзера (аватар + имя/роль) → ЛК, рядом «Выйти» */}
          <div className="border-t border-[var(--color-sidebar-border)] p-2">
            <div className={`flex items-center gap-1 ${collapsed ? 'flex-col' : ''}`}>
              <Link
                href="/profile"
                className={`flex items-center gap-2 min-w-0 flex-1 rounded-[9px] px-1.5 py-1.5 transition-colors hover:bg-[var(--color-sidebar-hover-bg)] ${collapsed ? 'justify-center flex-none' : ''}`}
                title="Личный кабинет"
              >
                <span className="rounded-full shrink-0 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.06)]">
                  <Avatar name={user.displayName} url={user.avatarUrl} size={30} />
                </span>
                {!collapsed && (
                  <span className="min-w-0 flex flex-col gap-px">
                    <span className="text-[12.5px] font-semibold text-[var(--color-sidebar-text)] truncate">{user.displayName}</span>
                    {user.roleName && (
                      <span className="text-[11px] text-[var(--color-sidebar-text-muted)] truncate">{user.roleName}</span>
                    )}
                  </span>
                )}
              </Link>
              {/* Быстрый переключатель темы — в строке пользователя, перед «Выйти» (правка владельца 01.12). */}
              <ThemeQuickToggle collapsed={collapsed} />
              {/* Свёрнутая рельса — «Зимняя тема» иконкой в той же колонке, под темой. */}
              {collapsed && <WinterThemeToggle collapsed />}
              <button
                onClick={logout}
                className="tap-target flex items-center justify-center text-[var(--color-sidebar-text-muted)] hover:text-[var(--color-negative)] hover:bg-[var(--color-negative-soft)] rounded-md p-1.5 shrink-0 transition-colors"
                title="Выйти"
              >
                <LogOut size={16} />
              </button>
            </div>
            {/* Второй ряд под темой — «Зимняя тема» вкл/выкл для всех, только в сезон (02.12). */}
            {!collapsed && <WinterThemeToggle collapsed={false} />}
          </div>
    </>
  );
}

// Состояние сайдбара (свёрнут/развёрнут) помним в cookie: layout читает её на сервере
// и отдаёт initialCollapsed — первый кадр сразу верный, без мигания и hydration mismatch.

function saveSidebarCollapsed(v: boolean) {
  try {
    document.cookie = `${SIDEBAR_COOKIE}=${v ? '1' : '0'}; path=/; max-age=31536000; SameSite=Lax`;
  } catch { /* cookie недоступны — просто не запоминаем */ }
}

export function AppShell({ children, user, initialCollapsed = false }: { children: React.ReactNode; user: SessionUser; initialCollapsed?: boolean }) {
  const pathname = usePathname();
  // Внутри Битрикса основное меню приложения НЕ показываем (правка владельца
  // 05.08: «зачем-то основное меню показывается… внутри Битрикса не надо,
  // только ЛК»): у портала своя навигация, а наша сюда добавляет второй уровень
  // меню и уводит человека из ЛК на страницы, которые всё равно не фреймятся
  // (CSP разрешает порталу только /profile/*). Режим спрашиваем у useAppMode —
  // правило CLAUDE.md №11, никаких собственных проверок window.self.
  const { mode } = useAppMode();
  const embedded = mode === 'bitrix-iframe';
  // Дефолт — сайдбар всегда развёрнут, включая Главную (задача 1688, кейс 6
  // UI/UX-аудита: владелец отменил спецкейс «Главная — свёрнутая рельса» из
  // брифа Главной, чтобы поведение было одинаковым на всех страницах). Ручной
  // тоггл сворачивания (кнопка PanelLeft/PanelLeftClose) не трогаем.
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [expanded, setExpanded] = useState<string>(pathname.startsWith('/realizations') ? 'Реализация' : 'Продажи');
  const [changelogOpen, setChangelogOpen] = useState(false);
  const [ideasOpen, setIdeasOpen] = useState(false);
  const router = useRouter();

  // Переход по ссылке из мобильного меню должен закрывать drawer
  useEffect(() => { setMobileOpen(false); }, [pathname]);

  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    router.push('/login');
  }

  // Режим «только чтение» (роль «Маркетолог», lib/auth/readOnly.ts): плашка над контентом + тост на 403.
  const readOnly = isReadOnlySession(user);

  return (
    <QueryProvider>
      <ReadOnlyProvider value={readOnly}>
      <TooltipProvider>
      {/* Зимний сезонный слой (BACKLOG «Зимнее оформление»): атрибуты на <html>, снег,
          сугроб, уборка. Сам решает, включён ли (флаг админа, даты, ЛК, режим запуска). */}
      <WinterProvider>
      <SnowLayer />
      <ThemeSync />
      <ActivityTracker />
      {/* Иконка валюты MLT (задача 2747): defs регистрируются один раз на весь
          авторизованный контур — дальше везде лёгкий <MltCoin/> через <use>. */}
      <MltCoinDefs />
      <div className="flex h-dvh overflow-hidden">
        {/* Desktop sidebar (на <md скрыт — вместо него drawer).
            Внутри Битрикса не рисуем вовсе: там своя навигация портала, а ЛК
            имеет собственную рельсу разделов. */}
        {/* group + relative — для ручки сворачивания на правой кромке (правка
            Иосифа 16.07: кнопка в шапке «бесила»; паттерн Notion/Linear — круглая
            ручка по центру кромки, hover-reveal: на десктопе появляется при
            наведении на сайдбар, на таче видна всегда — правило CLAUDE.md №5). */}
        {!embedded && (
        <aside
          className="frost-panel group relative hidden md:flex flex-col shrink-0 bg-[var(--color-sidebar-bg)] border-r border-[var(--color-sidebar-border)] transition-all duration-200 [backdrop-filter:var(--glass-blur)]"
          style={{ width: collapsed ? SIDEBAR_WIDTH_COLLAPSED : SIDEBAR_WIDTH_EXPANDED }}
        >
          <button
            onClick={() => { const next = !collapsed; setCollapsed(next); saveSidebarCollapsed(next); }}
            title={collapsed ? 'Развернуть меню' : 'Свернуть меню'}
            aria-label={collapsed ? 'Развернуть меню' : 'Свернуть меню'}
            aria-expanded={!collapsed}
            className="hover-reveal absolute -right-3 top-1/2 -translate-y-1/2 z-30 w-6 h-6 rounded-full border border-[var(--color-sidebar-border)] bg-[var(--color-bg-surface)] shadow-md flex items-center justify-center text-[var(--color-sidebar-text-muted)] hover:text-[var(--color-sidebar-active)] hover:border-[var(--color-sidebar-active)] transition-colors"
          >
            {collapsed ? <ChevronRight size={13} /> : <ChevronLeft size={13} />}
          </button>
          {/* Header — клик по лого/названию ведёт на Главную (бриф Главной).
              Свёрнутая рельса (52px) слишком узкая для лого+кнопки в один ряд —
              складываем в две строки, как rail-logo/rail-expand в утверждённом
              макете (analsteroid-home-mock.html), но toggle оставлен наверху,
              а не внизу у аватара — не переносим существующий механизм.
              Развёрнутое состояние (задача 1575, полировка): раньше был один
              общий flex-row (лого+название | тумблер Лайт/Про) versus крестик
              справа — тумблер жался к левому краю под лого, слоган резался
              truncate. Теперь три отдельных ряда: 1) лого+название+кнопка
              сворачивания в одну строку, 2) слоган на всю ширину строки, текст
              прижат к правому краю (не режется, задача 1599 — см.
              BRAND_TAGLINE_CLS), 3) тумблер Лайт/Про центрирован по ширине
              ВСЕЙ шапки (`flex justify-center`), а не только колонки лого. */}
          <div
            className={
              collapsed
                ? 'relative flex flex-col items-center justify-center gap-1.5 py-2.5 min-h-14 border-b border-[var(--color-sidebar-border)]'
                : 'relative flex flex-col border-b border-[var(--color-sidebar-border)]'
            }
          >
            {collapsed ? (
              <Link href="/home" title="Монолитика — на главную">
                <KulikovHead size={36} className="flex" />
              </Link>
            ) : (
              <>
                {/* pl-[22px] — лого и слоган в одном вертикальном ритме с иконками
                    пунктов меню (правка Иосифа 16.07): x иконки «Продажи» =
                    px-2 нава (8) + mx-1 пункта (4) + px-2.5 пункта (10) = 22px.
                    Кнопки сворачивания в шапке больше нет — ручка на кромке. */}
                {/* Робот Монолитик, черта и «МОНОЛИТИКА / аналитика» (дизайн Куликова,
                    #8857) — в обеих темах (01.12 остались только светлая и тёмная). */}
                <Link href="/home" className="flex items-center pl-[22px] pr-3 pt-4 pb-3.5 min-w-0" title="На главную">
                  <KulikovLockup />
                </Link>
              </>
            )}
            {/* Гирлянда по нижней кромке шапки сайдбара — только зимой (CSS .winter-only). */}
            {!collapsed && <WinterGarland />}
          </div>
          <SidebarBody
            collapsed={collapsed} pathname={pathname} user={user}
            expanded={expanded} setExpanded={setExpanded} logout={logout}
            changelogOpen={changelogOpen} onOpenChangelog={() => setChangelogOpen(true)}
            ideasOpen={ideasOpen} onOpenIdeas={() => setIdeasOpen(true)}
          />
        </aside>
        )}

        {/* Mobile drawer — тоже только вне Битрикса (иначе бургер в топбаре
            открывал бы меню, которого внутри портала быть не должно). */}
        {!embedded && mobileOpen && (
          <div className="fixed inset-0 z-50 md:hidden">
            <div className="absolute inset-0 bg-black/30" onClick={() => setMobileOpen(false)} />
            <aside className="relative flex flex-col h-full w-[260px] max-w-[80vw] bg-[var(--color-sidebar-bg)] shadow-[0_0_24px_rgba(0,0,0,0.12)] [backdrop-filter:var(--glass-blur)]">
              {/* Тот же двухрядный header, что у десктопного сайдбара — тумблер
                  Лайт/Про убран и здесь (правка Иосифа 16.07, остался в ЛК). */}
              <div className="flex flex-col border-b border-[var(--color-sidebar-border)] shrink-0">
                <div className="flex items-center justify-between gap-2 pl-[22px] pr-3 pt-3 pb-1">
                  {/* Тот же лочап с роботом, что в десктопном сайдбаре */}
                  <Link href="/home" className="flex items-center min-w-0 pb-2" title="На главную">
                    <KulikovLockup compact />
                  </Link>
                  <button
                    onClick={() => setMobileOpen(false)}
                    className="tap-target text-[var(--color-sidebar-text-muted)] hover:text-[var(--color-sidebar-text)] hover:bg-[var(--color-sidebar-hover-bg)] p-1 rounded-md shrink-0 transition-colors"
                  >
                    <X size={18} />
                  </button>
                </div>
              </div>
              <SidebarBody
                collapsed={false} pathname={pathname} user={user}
                expanded={expanded} setExpanded={setExpanded} logout={logout}
                changelogOpen={changelogOpen} onOpenChangelog={() => setChangelogOpen(true)}
                ideasOpen={ideasOpen} onOpenIdeas={() => { setIdeasOpen(true); setMobileOpen(false); }}
              />
            </aside>
          </div>
        )}

        {/* Main */}
        <div className="flex-1 flex flex-col overflow-hidden min-w-0">
          {/* Mobile topbar — гамбургер убран (задача 2764): его роль теперь
              у «Ещё» в нижнем таб-баре (BottomTabBar ниже), два разных
              контрола на одно и то же действие — лишний хром на 375px. */}
          <div className={`${embedded ? 'hidden' : 'md:hidden'} frost-panel relative flex items-center gap-1.5 h-12 px-3 bg-[var(--color-sidebar-bg)] border-b border-[var(--color-sidebar-border)] shrink-0 [backdrop-filter:var(--glass-blur)]`}>
            <Link href="/home" className="flex items-center gap-1.5 min-w-0" title="На главную">
              <KulikovHead size={30} className="flex" />
              <span className="text-[var(--color-sidebar-text)] font-semibold text-sm tracking-wide truncate">Монолитика</span>
            </Link>
            <WinterGarland />
          </div>
          {readOnly && <ReadOnlyBanner />}
          <main className="flex-1 overflow-hidden flex flex-col">
            {children}
          </main>
          {/* Нижняя навигация (задача 2764) — flex-сиблинг main, не fixed-оверлей:
              main отдаёт ей реальную высоту, поэтому ни одной из ~30 страниц с
              собственным h-full не нужно ничего менять под новый нижний бар. */}
          {/* «Рейтинг» в нижнем таб-баре — тот же гейт, что у пункта «Ещё»
              (задача Иосифа 10.09): админ (зеркало FULL_ACCESS_ROLES) ИЛИ право
              section.rating из матрицы прав. */}
          <BottomTabBar
            onMore={() => setMobileOpen(true)}
            showRating={user.isSuperadmin || user.roleName === 'Администратор' || isViewAllRole(user) || hasPerm(user, 'section.rating')}
          />
        </div>
      </div>
      {changelogOpen && (
        <ChangelogPanel
          onClose={() => setChangelogOpen(false)}
          onOpenIdeas={() => setIdeasOpen(true)}
        />
      )}
      {ideasOpen && <IdeasPanel onClose={() => setIdeasOpen(false)} />}
      </WinterProvider>
      </TooltipProvider>
      </ReadOnlyProvider>
    </QueryProvider>
  );
}

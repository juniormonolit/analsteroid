'use client';
import { useState, useMemo, useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { X, ArrowLeft, ArrowUp, ArrowDown, Columns3, Copy, Check, MessageCircle, ChevronDown, ChevronRight, ListPlus, ListChecks, History } from 'lucide-react';
import { format } from 'date-fns';
import { ru } from 'date-fns/locale';
import type { DateRange } from '@/lib/period';
import { recomputeComparison } from '@/lib/period';
import type { DealFilter } from '@/lib/metrics/dealFilters';
import type { Metric, ComparisonDisplay, DealScope, ClientType, ProductGroupMode, AccountType, TotalsMetricValue, BorderMode, Grouping } from '@/lib/metrics/types';
import type { MetricHighlightConfig } from '@/lib/saved-reports/types';
import { DEAL_FIELDS, DEFAULT_DEAL_FIELDS } from '@/lib/reports/dealFields';
import { KC_GOODS_COL, mergeDealColumnOrder, moveDealColumn, orderDealColumns } from '@/lib/reports/dealColumnOrder';
import { useDealColumnOrder } from './useDealColumnOrder';
import { ENTITY_COLOR } from '@/lib/metrics/entity-colors';
import { dealsCountLabel } from '@/lib/format/pluralize';
import { CLIENT_FAMILY_METRIC_IDS } from '@/features/reports/engine/clientDrilldownShared';
import dynamic from 'next/dynamic';

// Карточка заказчика из дрилла (задача 17.08) — динамически: она сама умеет
// открывать карточку сделки, статический импорт дал бы цикл модулей.
const CustomerCardLoader = dynamic(
  () => import('@/features/customers/ui/CustomerCardLoader').then(m => m.CustomerCardLoader),
  { ssr: false },
);
import { UNDEFINED_LABEL, UNASSIGNED_LABEL, NO_SOURCE_LABEL, NO_PRODUCT_GROUP_LABEL, isCustomDimension, splitSourceRowId, type SourceDimension, type DrilldownDimension } from '@/lib/marketing/dimensions';
import { sourceProject, splitAttrRowId } from '@/lib/marketing/sourceAttrs';
import { useMarketingCatalog, useSourceDimensionOptions } from '@/features/marketing/lib/useMarketingCatalog';
import { SearchSelect } from '@/components/ui/SearchSelect';
import { branchLabel } from '@/lib/org/branchLabel';
import { computeCalculated } from '@/features/reports/engine/calculated';
import { ReportTable, type RowDeltas } from './ReportTable';
import { formatValue } from '@/lib/format';
import type { RowTaskCaps, RowTaskInput, RowTaskRow } from '@/features/reports/rowTask';
import { DealCard } from './DealCard';
import { DealChatPanel } from './DealChatPanel';
import { useCanAssignTasks } from '@/features/tasker/ui/create/useCanAssignTasks';
import { fetchAssignableManagers, fetchDealTaskStatus } from '@/features/tasker/ui/create/api';
import { TASKER_VERDICT_LABELS, type TaskerDealTaskItem, type TaskerDealTaskStatusResponse } from '@/features/tasker/types';
import { Popover } from '@/components/ui/Popover';
// Форма «Задача по сделке» (Задачник, миграция 289) — лениво: нужна только тем, у кого есть право.
const DealTaskDrawer = dynamic(() => import('@/features/tasker/ui/create/DealTaskDrawer').then(m => m.DealTaskDrawer), { ssr: false });
// Окно уже поставленной задачи (отметка «задача уже стоит», 09.12) — тоже лениво.
const DealTaskOverlay = dynamic(() => import('@/features/tasker/ui/deal/DealTaskOverlay').then(m => m.DealTaskOverlay), { ssr: false });
// Задача доски ПП/БЧ из отметки «ПП N» / «БЧ N» (собрание 10.12) — окно только для чтения, лениво.
const BoardTaskOverlay = dynamic(() => import('@/features/tasker/ui/deal/BoardTaskOverlay').then(m => m.BoardTaskOverlay), { ssr: false });
import { useSlideClose } from '@/lib/hooks/useSlideClose';
import { useEscapeClose } from '@/lib/hooks/useEscapeClose';
import { PanelCloseTab } from '@/components/ui/PanelCloseTab';
import { SLIDE_BACKDROP_BG } from '@/components/ui/SlideBackdrop';
import { PeriodRangeControls, DepartmentPicker, GroupingSelector } from './FilterBar';
import { FiltersMenu } from './FiltersMenu';
import { ProductDetailView } from './ProductDetailView';
import { trackExport } from '@/lib/activity/client';
import type { KcGoodsDealMark } from '@/lib/reports/kcGoodsMarks';
import { KcGoodsDealCell, isKcMismatch } from './KcGoodsMark';

export interface Deal {
  deal_id: number;
  deal_name: string;
  amount: string;
  created_at: string;
  sold_at: string | null;
  delivered_at: string | null;
  lost_at: string | null;
  expected_close_date: string | null;
  /** «Дело на» — срок ближайшего открытого дела; undefined — источник списка поле не отдаёт. */
  next_activity_at?: string | null;
  source_id: string | null;
  source_name: string | null;
  /** Заказчик сделки — компания, иначе контакт (кэш client_names; промах — null). */
  client_name?: string | null;
  reserved_at: string | null;
  confirmed_at: string | null;
  manager_id: string;
  manager_name: string;
  stage_name: string | null;
  stage_event_type: string | null;
  /** Режим пачек: сделка попала в выборку как «зомби» (висяк, засчитанный проигранным). */
  is_zombie?: boolean;
  product_group_display: string;
  funnel_name: string | null;
  // Задача #2385: группировка списка сделок drill-down «По отделу/По филиалу» — те
  // же поля, что и в byManagers.ts (ReportRow.teamId/teamName/branchName), только
  // резолвятся сервером по менеджеру КАЖДОЙ сделки (см. app/api/reports/deals/route.ts).
  team_id: string | null;
  /** Головная товарная группа сделки (поле есть в ответе /api/reports/deals). */
  head_group_name?: string | null;
  team_name: string | null;
  branch_name: string | null;
  /** «Товары КЦ в сделке» (миграция 325): есть ли среди позиций товар КЦ-категории сделки.
   *  Поле приходит, только когда роут его считал (режим «Категория КЦ» / метрика). */
  kc_goods?: KcGoodsDealMark | null;
}

export interface DrilldownTarget {
  id: string;
  name: string;
  metricId?: string;
  metricName?: string;
  // Групповые цели: подытог отдела/филиала или строка «Итого» — открывают
  // плоский список сделок всего среза (мини-отчёт по одной сущности не имеет смысла)
  kind?: 'team' | 'branch' | 'total' | 'managers' | 'productGroups';
}

// Суб-дрилл из мини-отчёта: клик по цифре «строка × метрика» → сделки,
// отфильтрованные по ОБОИМ измерениям и метрике.
interface SubDrill {
  rowName: string;
  metricId: string;
  metricName?: string;
  managerId?: string;
  productGroup?: string;
  sourceDim?: SourceDimension;
  sourceVal?: string;
  /** Отдел строки маркетингового отчёта в группировке по отделам (uuid). */
  teamId?: string;
}

/**
 * Параметры /api/reports/deals для строки маркетингового отчёта: при группировке по
 * отделам id строки — «значение@@отдел» (bySources.ts), значит фильтр источника + отдел.
 */
function sourceRowDealParams(dim: SourceDimension, rowId: string): Record<string, string> {
  const { value, teamId } = splitSourceRowId(rowId);
  return { sourceDim: dim, sourceVal: value, ...(teamId ? { teamId } : {}) };
}

/** Строка отчёта по товарным группам; при группировке по отделу/филиалу — «группа@@отдел» (баг 22.12). */
function productGroupRowDealParams(rowId: string): Record<string, string> {
  const { value, teamId } = splitSourceRowId(rowId);
  return { productGroup: value, ...(teamId ? { teamId } : {}) };
}

interface Props {
  target: DrilldownTarget;
  // 'period' — отчёт «По периодам» (задача 09.08): цель дрилла — БАКЕТ времени.
  // Отдельного запроса под него не нужно: страница передаёт сюда `period`, уже
  // суженный до границ бакета, поэтому мини-отчёт и списки сделок строятся
  // существующими движками «по менеджерам»/«по товарным группам» за это окно.
  // 'client' — отчёт «По клиентам» (задача 10.08): цель — клиент, дрилл всегда
  // плоский список его сделок (мини-отчёт «клиент × вторая сущность» не строим).
  dimensionType: 'manager' | 'product-group' | 'source' | 'period' | 'client';
  /** «По периодам»: в какой разрез проваливается бакет (он же — строки мини-отчёта). */
  periodDimension?: 'managers' | 'product-groups';
  period: DateRange;
  comparison?: DateRange;
  dealScope: DealScope;
  clientType?: ClientType;
  productGroupMode: ProductGroupMode;
  metricIds: string[];
  departmentIds?: string[];
  accountType?: AccountType;
  dealFields?: string[];
  /** «Фильтр сделок» отчёта — дрилл-даун обязан резать тем же условием. */
  dealFilters?: DealFilter[];
  /** Режим «Последние N закрытых сделок»: список должен показывать сделки пачки, не периода. */
  batch?: { size: number; useZombies: boolean } | null;
  sortBy?: string | null;
  sortDir?: 'asc' | 'desc';
  // Report-level «Группировка в drilldown» setting (true = grouped mini-report, false = flat deals)
  grouped?: boolean;
  onGroupedChange?: (v: boolean) => void;
  // Marketing (by-sources): main dimension of the report + second dimension for the mini-report
  sourceDimension?: SourceDimension;
  drilldownDimension?: DrilldownDimension;
  onDrilldownDimensionChange?: (d: DrilldownDimension) => void;
  // Extra header controls (Фильтры / Вид buttons mirroring the main toolbar)
  toolbarExtras?: React.ReactNode;
  // Клик по строке сделки → карточка (проставляется обёрткой DrilldownDrawer)
  onDealOpen?: (id: number) => void;
  onClose: () => void;
  // Настройки отображения метрик — те же, что в основном отчёте (тепловая карта,
  // подсветки, режим сравнения и т.д.); мини-отчёт рендерится тем же ReportTable.
  comparisonDisplay?: ComparisonDisplay;
  metricDisplayModes?: Record<string, ComparisonDisplay>;
  comparisonThreshold?: number;
  highlights?: Record<string, MetricHighlightConfig>;
  metricDecimalOverrides?: Record<string, number>;
  metricBorders?: Record<string, { l?: number; r?: number }>;
  metricThresholdOverrides?: Record<string, number>;
  accentedMetricIds?: string[];
  barMetricIds?: string[];
  heatmapMetricIds?: string[];
  heatmapInvertedIds?: string[];
  colorizeMetrics?: boolean;
  // «Зебра» (правка владельца 09.07): та же настройка «Вид», что и в основном отчёте
  // (общее состояние SalesReportPage) — мини-отчёт рендерится тем же ReportTable.
  zebra?: boolean;
  // «Границы» (п.4 правок 09.07) — та же общая настройка «Вид», что и в основном отчёте.
  borderMode?: BorderMode;
  numberAlign?: 'left' | 'center' | 'right';
  pinnedMetricIds?: string[];
  columnGroups?: { name: string; metricIds: string[] }[];
  density?: 'compact' | 'normal' | 'relaxed';
  // «Масштаб таблиц» ЛК (бриф 09.07, п.3) — глобальный per-user множитель, применяется
  // и к мини-отчёту (ReportTable), и к списку сделок (DealsTable) внутри дрилл-дауна.
  tableScale?: number;
  /** «Поставить задачу» из строки мини-отчёта (встреча 21.12: «на любом уровне дриллдауна»). Форму открывает
   *  страница отчёта (она знает название отчёта и держит формы); нет — иконки в мини-отчёте нет. */
  onRowTask?: (t: Omit<RowTaskInput, 'reportTitle'>) => void;
  rowTaskCaps?: RowTaskCaps;
}

function fmt(s: string | null) {
  if (!s) return '—';
  return format(new Date(s), 'd MMM', { locale: ru });
}
function fmtMoney(v: number | string | null) {
  const n = Number(v);
  if (!v || isNaN(n)) return '—';
  return n.toLocaleString('ru-RU', { maximumFractionDigits: 0 }) + ' ₽';
}

type DealSort = { key: string; dir: 'asc' | 'desc' } | null;

// ── Стадия сделки (полоска слева в списке + дефолтная сортировка, правка владельца) ──
// Тип стадии, используемый И для цвета полоски, И для группировки при дефолтной
// сортировке — источник истины один (см. dealStage ниже).
type DealStage = 'shipment' | 'sale' | 'reservationConfirmed' | 'reservation' | 'inProgress' | 'refusal';

// Определение ТЕКУЩЕЙ стадии сделки (задача #2367, фикс «шрамов»: раньше цвет
// красился по факту НАЛИЧИЯ lost_at — навсегда, даже если сделку потом вернули
// в работу и продали/отгрузили; 14–25% реально проданных сделок красились
// красным). Источник истины — event_type ТЕКУЩЕЙ стадии сделки (sa.stages.
// event_type через d.stage_id, JOIN уже был в SELECT): lost — красный, ТОЛЬКО
// если сделка СЕЙЧАС на стадии с event_type='lost'.
//
// Задача #2532 (Серёга, сделка 226960): #2367 закрыл терминальный «шрам» от
// lost_at, но для 'created'/'called' оставил ДРУГОЙ, симметричный «шрам» —
// красил по последней ДОСТИГНУТОЙ milestone-дате (sold_at/delivered_at/…),
// если сделку откатили обратно в раннюю стадию. Живой пример на проде —
// сделка 225530 ("Заполнил все материалы и запланировал звонок (B2C)",
// event_type='called', но sold_at заполнен от прошлого цикла): текст —
// текущая ранняя стадия, бейдж — синий «Продажа» по стухшему sold_at.
// Тот же класс бага, что и «шрам» #2367, просто с другим предикатом.
// Правило владельца («цвет ВСЕГДА следует текущей стадии») теперь без
// исключений: 7 значений sa.stages.event_type (created/called/reserved/
// confirmed/sold/shipped/lost, см. CHECK-констрейнт) размечены явно, без
// milestone-фолбэка. 'created'/'called'/не резолвилось — нейтрально
// (inProgress), как и раньше для этих же случаев с пустыми milestone-датами.
function dealStage(deal: Deal): DealStage {
  switch (deal.stage_event_type) {
    case 'lost': return 'refusal';
    case 'shipped': return 'shipment';
    case 'sold': return 'sale';
    case 'confirmed': return 'reservationConfirmed';
    case 'reserved': return 'reservation';
    case 'created':
    case 'called':
    default:
      // 'created' | 'called' | null (event_type не пришёл/стадия не резолвилась)
      return 'inProgress';
  }
}

// Цвет полоски строки — та же палитра, что у автоцвета метрик (entity-colors.ts),
// НЕ хардкодим новые оттенки. «В работе» — без цвета (null → полоска не рисуется).
function dealStageColor(deal: Deal): string | null {
  const stage = dealStage(deal);
  if (stage === 'inProgress') return null;
  return ENTITY_COLOR[stage];
}

// Порядок групп для ДЕФОЛТНОЙ сортировки списка сделок (когда сортировка по
// колонке не выбрана юзером): Отгрузки → Продажи → Подтв. брони → Брони →
// В работе → Отказы (отказы — в самый низ, несмотря на то что при определении
// стадии выше «проигрыш» проверяется первым — это два разных порядка).
const DEAL_STAGE_SORT_ORDER: Record<DealStage, number> = {
  shipment: 0,
  sale: 1,
  reservationConfirmed: 2,
  reservation: 3,
  inProgress: 4,
  refusal: 5,
};

// Дефолтный порядок (сортировка по колонке не выбрана): группы по стадии сверху
// вниз, внутри группы — по сумме убыванием.
function sortDealsDefault(arr: Deal[]): Deal[] {
  return [...arr].sort((a, b) => {
    const ga = DEAL_STAGE_SORT_ORDER[dealStage(a)];
    const gb = DEAL_STAGE_SORT_ORDER[dealStage(b)];
    if (ga !== gb) return ga - gb;
    return (Number(b.amount) || 0) - (Number(a.amount) || 0);
  });
}

function sortDealsBy(arr: Deal[], dealSort: DealSort): Deal[] {
  // Ручная сортировка по клику на заголовок колонки ПЕРЕКРЫВАЕТ дефолтный
  // порядок по стадии; без неё — группировка по стадии (см. sortDealsDefault).
  if (!dealSort) return sortDealsDefault(arr);
  const def = DEAL_FIELDS.find(f => f.key === dealSort.key);
  const m = dealSort.dir === 'asc' ? 1 : -1;
  return [...arr].sort((a, b) => {
    if (dealSort.key === 'deal_id') return m * (a.deal_id - b.deal_id);
    const av = (a as unknown as Record<string, string | null>)[dealSort.key];
    const bv = (b as unknown as Record<string, string | null>)[dealSort.key];
    if (def?.kind === 'money') return m * ((Number(av) || 0) - (Number(bv) || 0));
    if (def?.kind === 'date') return m * ((av ? +new Date(av) : 0) - (bv ? +new Date(bv) : 0));
    return m * String(av ?? '').localeCompare(String(bv ?? ''), 'ru');
  });
}

// ── Чаты по сделкам: статусы тредов текущего пользователя (индикация кнопки) ──
// null = права action.deal_chats нет (эндпоинт вернул 403) — кнопка не рендерится.
type ChatStatusMap = Record<number, { status: 'sent' | 'replied'; unread: boolean }>;

// Кнопки справа от названия (задача владельца 20.07): копировать ссылку CRM (всем)
// и «Сообщение менеджеру» (право action.deal_chats). Прячутся до hover строки
// (.row-reveal-item — на таче видны всегда, правило CLAUDE.md №5), НО кнопка
// сообщения с существующим тредом видна всегда: зелёная — отправлено, красная —
// есть непрочитанный ответ менеджера.
function DealNameCell({ deal, chat, onTask, task }: {
  deal: Deal;
  chat: { map: ChatStatusMap; onOpen: (d: Deal) => void } | null;
  /** «Поставить задачу по сделке» (Задачник): есть право action.tasker.assign и менеджер сделки в зоне. */
  onTask?: (d: Deal) => void;
  /** Задачи по сделке (отметки 09.12–10.12) — см. DealTaskMarks. onOpen — окно Задачника, onOpenBoard — задача доски ПП/БЧ. */
  task?: { status: DealTaskStatus; onOpen: (taskId: number) => void; onOpenBoard: (taskId: number) => void };
}) {
  const [copied, setCopied] = useState(false);
  const url = `https://td.monolit-crm.ru/crm/deal/details/${deal.deal_id}/`;
  const st = chat?.map[deal.deal_id];
  return (
    <span className="flex items-center gap-0.5 max-w-[460px]">
      <a href={url} target="_blank" rel="noopener noreferrer"
         onClick={e => e.stopPropagation()}
         className="truncate hover:text-[var(--color-accent)] hover:underline transition-colors" title={deal.deal_name}>
        {deal.deal_name || '—'}
      </a>
      <button
        onClick={e => {
          e.stopPropagation();
          navigator.clipboard.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); trackExport('deal_link', 'copy', 1); });
        }}
        className="row-reveal-item tap-target shrink-0 p-0.5 text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors"
        title="Копировать ссылку на сделку в Битриксе"
      >
        {copied ? <Check size={13} className="text-[var(--color-positive,#2f9e44)]" /> : <Copy size={13} />}
      </button>
      {chat && (
        <button
          onClick={e => { e.stopPropagation(); chat.onOpen(deal); }}
          className={`${st ? '' : 'row-reveal-item '}tap-target shrink-0 p-0.5 transition-colors ${
            st?.unread ? 'text-[var(--color-negative,#e03131)]'
              : st ? 'text-[var(--color-positive,#2f9e44)]'
              : 'text-[var(--color-text-muted)] hover:text-[var(--color-text)]'
          }`}
          title={st?.unread ? 'Есть ответ менеджера' : st ? 'Сообщение отправлено — открыть переписку' : 'Написать менеджеру через бота'}
        >
          <MessageCircle size={13} fill={st ? 'currentColor' : 'none'} />
        </button>
      )}
      {/* Отметки задач по сделке (09.12 → собрание 10.12): каждая подписана и ведёт на свои задачи — «стоит сейчас»
          (Задачник, цветная), «ставилась N» (Задачник, прошлые), «ПП N» / «БЧ N» (доски). «Поставить задачу» — рядом, как была. */}
      {task && <DealTaskMarks status={task.status} onOpen={task.onOpen} onOpenBoard={task.onOpenBoard} />}
      {onTask && (
        <button
          onClick={e => { e.stopPropagation(); onTask(deal); }}
          className="row-reveal-item tap-target shrink-0 p-0.5 text-[var(--color-text-muted)] hover:text-[var(--color-accent)] transition-colors"
          title={task?.status.mark ? 'Поставить ещё одну задачу по сделке (Задачник)' : 'Поставить задачу по сделке (Задачник)'} aria-label="Поставить задачу по сделке"
        >
          <ListPlus size={13} />
        </button>
      )}
    </span>
  );
}

// ── Отметки задач по сделке ──
// 09.12 (РОП: «около сделки отметку, что поставлена задача») — «стоит сейчас»; 10.12 — «ставилась раньше» и доски.
// Собрание 10.12: значки путали («а почему здесь значок другой?») и по ним нельзя было перейти («нажимаю на БЧ 1 —
// нельзя посмотреть, что там ответили»). Теперь каждая отметка — подписанная плашка-ссылка на СВОИ задачи:
//   • «стоит до 12.12» / «просрочена» / «ждёт приёмки» — открытая задача Задачника, цветная (зелёная / красная / акцент);
//   • «ставилась 2» — прошлые задачи Задачника (закрыты, отклонены, отменены), тихая, пунктирная рамка;
//   • «ПП 2», «БЧ 1» — задачи досок повторных и больших чеков; есть открытые — плотная, только закрытые — пунктир.
// Одна задача — клик сразу открывает окно поверх отчёта; несколько — список (дата, кто → кому, итог), из него — каждую.
// Данные — /api/tasker/deal-tasks/status (пакетом на таблицу, items — сами задачи).
type DealTaskStatus = {
  mark: TaskerDealTaskStatusResponse['tasks'][number] | null;
  past: TaskerDealTaskStatusResponse['past'][number] | null;
  boards: TaskerDealTaskStatusResponse['boards'][number] | null;
  items: TaskerDealTaskItem[];
};

const MSK_TZ = 'Europe/Moscow';
/** «чт 10.12 17:50» по Москве (срок задачи). */
function fmtTaskDeadline(iso: string): string {
  const d = new Date(iso);
  const wd = d.toLocaleDateString('ru-RU', { weekday: 'short', timeZone: MSK_TZ });
  const dm = d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', timeZone: MSK_TZ });
  const hm = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: MSK_TZ });
  return `${wd} ${dm} ${hm}`;
}
const fmtDm = (iso: string) => new Date(iso).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', timeZone: MSK_TZ });

const ITEM_STATE_TEXT: Record<TaskerDealTaskItem['state'], string> = {
  in_progress: 'в работе', review: 'ждёт приёмки', overdue: 'срок прошёл', done: 'завершена', rejected: 'отклонена', cancelled: 'отменена',
};
const ITEM_STATE_CLS: Record<TaskerDealTaskItem['state'], string> = {
  in_progress: 'text-[var(--color-positive,#2f9e44)]', review: 'text-[var(--color-accent)]', overdue: 'text-[var(--color-negative,#e03131)]',
  done: 'text-[var(--color-text-secondary)]', rejected: 'text-[var(--color-text-muted)]', cancelled: 'text-[var(--color-text-muted)]',
};
const isOpenItem = (it: TaskerDealTaskItem) => it.state === 'in_progress' || it.state === 'review' || it.state === 'overdue';

type MarkGroup = {
  key: 'now' | 'past' | 'repeat' | 'big';
  /** Текст на плашке. */
  label: string;
  /** Заголовок списка и первая строка подсказки. */
  heading: string;
  items: TaskerDealTaskItem[];
  /** Всего задач (список может быть урезан до последних 30). */
  total: number;
  cls: string;
  icon: React.ReactNode;
};

/** Плашки отметок по сделке — в порядке важности: стоит сейчас → ставилась → ПП → БЧ. */
function markGroups(st: DealTaskStatus): MarkGroup[] {
  const out: MarkGroup[] = [];
  const tasker = st.items.filter(i => i.source === 'tasker');
  const now = tasker.filter(isOpenItem);
  if (st.mark && now.length) {
    const m = st.mark;
    const label = now.length > 1 ? `стоит: ${now.length}` : m.state === 'overdue' ? 'просрочена' : m.state === 'review' ? 'ждёт приёмки' : `стоит до ${fmtDm(m.deadline)}`;
    const tone = m.state === 'overdue' ? 'border-[var(--color-negative,#e03131)] text-[var(--color-negative,#e03131)]'
      : m.state === 'review' ? 'border-[var(--color-accent)] text-[var(--color-accent)]'
      : 'border-[var(--color-positive,#2f9e44)] text-[var(--color-positive,#2f9e44)]';
    out.push({ key: 'now', label, heading: now.length > 1 ? `Задачник: стоят сейчас ${now.length} задачи` : 'Задачник: задача стоит сейчас',
      items: now, total: m.count, cls: `border font-semibold ${tone}`, icon: <ListChecks size={11} strokeWidth={2.5} aria-hidden /> });
  }
  const past = tasker.filter(i => !isOpenItem(i));
  if (st.past && past.length) {
    out.push({ key: 'past', label: `ставилась ${st.past.count}`, heading: 'Задачник: ставилась раньше (закрыта, отклонена или отменена)',
      items: past, total: st.past.count, cls: 'border border-dashed border-[var(--color-border-strong,var(--color-border))] text-[var(--color-text-muted)]',
      icon: <History size={11} aria-hidden /> });
  }
  for (const [key, short, name] of [['repeat', 'ПП', 'Доска повторных продаж (ПП)'], ['big', 'БЧ', 'Доска больших чеков (БЧ)']] as const) {
    const items = st.items.filter(i => i.source === key);
    if (!items.length) continue;
    const open = key === 'repeat' ? st.boards?.repeat ?? 0 : st.boards?.big ?? 0;
    const closed = key === 'repeat' ? st.boards?.repeatClosed ?? 0 : st.boards?.bigClosed ?? 0;
    out.push({ key, label: `${short} ${open + closed}`,
      heading: `${name}: ${[open ? `открыто ${open}` : null, closed ? `закрыто ${closed}` : null].filter(Boolean).join(', ')}`,
      items, total: open + closed,
      cls: open ? 'border border-[var(--color-text-secondary)] bg-[var(--color-bg-hover)] font-medium text-[var(--color-text)]'
        : 'border border-dashed border-[var(--color-border-strong,var(--color-border))] text-[var(--color-text-muted)]',
      icon: null });
  }
  return out;
}

/** Строка задачи в списке и подсказке: «05.12 · принята 06.12 · Иванов → Петров» (Задачник) или название доски. */
function itemLines(it: TaskerDealTaskItem): { top: string; bottom: string | null } {
  const when = isOpenItem(it)
    ? (it.deadline ? `до ${fmtTaskDeadline(it.deadline)}` : 'без срока')
    : `${ITEM_STATE_TEXT[it.state]}${it.endedAt ? ` ${fmtDm(it.endedAt)}` : ''}`;
  const top = `${fmtDm(it.createdAt)} · ${isOpenItem(it) ? `${ITEM_STATE_TEXT[it.state]}, ${when}` : when}`;
  const who = [it.creatorName, it.executorName].some(Boolean) ? `${it.creatorName ?? '—'} → ${it.executorName ?? '—'}` : null;
  const verdict = it.verdict ? `итог: ${TASKER_VERDICT_LABELS[it.verdict].toLowerCase()}` : null;
  const bottom = [it.title, who, verdict].filter(Boolean).join(' · ') || null;
  return { top, bottom };
}

function DealTaskMarks({ status, onOpen, onOpenBoard }: {
  status: DealTaskStatus; onOpen: (taskId: number) => void; onOpenBoard: (taskId: number) => void;
}) {
  const groups = markGroups(status);
  if (!groups.length) return null;
  const open = (it: TaskerDealTaskItem) => (it.source === 'tasker' ? onOpen(it.taskId) : onOpenBoard(it.taskId));
  return <>{groups.map(g => <MarkChip key={g.key} group={g} onPick={open} />)}</>;
}

function MarkChip({ group: g, onPick }: { group: MarkGroup; onPick: (it: TaskerDealTaskItem) => void }) {
  const [open, setOpen] = useState(false);
  const single = g.items.length === 1 && g.total <= 1 && g.items[0].openable ? g.items[0] : null;
  const first = itemLines(g.items[0]);
  const title = single
    ? [g.heading, `${first.top}${first.bottom ? ` · ${first.bottom}` : ''}`, 'Нажмите — открыть задачу'].join('\n')
    : `${g.heading}\nНажмите — список задач`;
  const chip = 'tap-target inline-flex h-[18px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded px-1 text-[10.5px] leading-none transition-opacity hover:opacity-80';
  const body = <>{g.icon}{g.label}</>;
  if (single) {
    return (
      <button type="button" onClick={e => { e.stopPropagation(); onPick(single); }} className={`${chip} ${g.cls}`} title={title} aria-label={title}>
        {body}
      </button>
    );
  }
  const row = 'flex min-h-11 w-full flex-col justify-center gap-0.5 rounded-md px-2.5 py-1.5 text-left';
  return (
    <Popover open={open} onOpenChange={setOpen} align="start" className="w-80 max-w-[calc(100vw-16px)] p-1.5"
      trigger={<button type="button" onClick={e => e.stopPropagation()} className={`${chip} ${g.cls}`} title={title} aria-label={title}>{body}</button>}>
      {/* Клики внутри поповера всплывают по React-дереву до строки таблицы (onDealOpen) — гасим. */}
      <div onClick={e => e.stopPropagation()} className="flex max-h-[60dvh] flex-col overflow-y-auto">
        <div className="px-2.5 pb-1.5 pt-1 text-xs font-medium leading-snug text-[var(--color-text-secondary)]">{g.heading}</div>
        {g.items.map(it => {
          const l = itemLines(it);
          const inner = (
            <>
              <span className={`text-[13px] ${ITEM_STATE_CLS[it.state]}`}>{l.top}</span>
              {l.bottom && <span className="break-words text-xs text-[var(--color-text-muted)]">{l.bottom}</span>}
            </>
          );
          return it.openable ? (
            <button key={`${it.source}-${it.taskId}`} type="button" className={`${row} hover:bg-[var(--color-bg-hover)]`}
              onClick={() => { setOpen(false); onPick(it); }} title="Открыть задачу">
              {inner}
            </button>
          ) : (
            <div key={`${it.source}-${it.taskId}`} className={`${row} opacity-80`} title="Отменённую задачу окно не открывает">{inner}</div>
          );
        })}
        {g.total > g.items.length && (
          <div className="px-2.5 pb-1 pt-1.5 text-xs text-[var(--color-text-muted)]">Показаны последние {g.items.length} из {g.total}</div>
        )}
      </div>
    </Popover>
  );
}

// «Дело на» (просьба РОПа 02.12): срок ближайшего открытого дела по сделке.
// Просрочено (срок уже прошёл) — красным, нет дела — «—». Год пишем, только если
// он не текущий (дела ставят и на следующий год). Источник списка, который поле
// не отдаёт (клиентский дрилл), — пусто с подсказкой, а не «—»: «—» тут значит
// «дела нет», а это было бы враньём.
function NextActivityCell({ deal }: { deal: Deal }) {
  if (deal.next_activity_at === undefined) {
    return <span title="В этом списке дата дела не загружается">·</span>;
  }
  if (!deal.next_activity_at) {
    return <span title="Открытых дел со сроком нет (или сделка закрыта)">—</span>;
  }
  const d = new Date(deal.next_activity_at);
  const overdue = d.getTime() < Date.now();
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return (
    <span
      className={overdue ? 'font-medium text-[var(--color-negative,#e03131)]' : undefined}
      title={`${overdue ? 'Просрочено: ' : 'Ближайшее дело: '}${format(d, 'd MMMM yyyy, HH:mm', { locale: ru })}`}
    >
      {format(d, sameYear ? 'd MMM' : 'd MMM yy', { locale: ru })}
    </span>
  );
}

// ── Deal sub-table (row expansion in the mini-report / flat list) ───────────
function dealCell(deal: Deal, key: string) {
  const def = DEAL_FIELDS.find(f => f.key === key);
  const v = (deal as unknown as Record<string, unknown>)[key] as string | null;
  if (key === 'stage_name') {
    // Бейдж стадии (п.4 правок 09.07/2) — тот же цвет, что и полоска слева
    // (dealStageColor/ENTITY_COLOR, см. ниже). «В работе» — нейтральный серый бейдж
    // (не «голый текст»), чтобы плашка была единообразно у всех строк колонки.
    const color = dealStageColor(deal);
    const text = deal.stage_name ?? '—';
    return (
      <span className="inline-flex items-center gap-1 whitespace-nowrap">
        <span
          className="inline-block px-1.5 py-0.5 rounded"
          style={color
            ? { backgroundColor: `color-mix(in srgb, ${color} var(--color-highlight-pct, 68%), var(--color-mix-base, white))`, color: 'var(--color-num, #000)' }
            : { backgroundColor: 'var(--color-border)', color: 'var(--color-text-muted)' }}
        >
          {text}
        </span>
        {/* Зомби (режим пачек): сделка не продана и не проиграна, в выборку попала по
            правилу висяка — без пометки она читается как живая (правка владельца 28.09). */}
        {deal.is_zombie && (
          <span
            title="Зомби: сделка не продана и не проиграна, в выборку попала как висяк по правилам из «Настройки → Пачки сделок и зомби»"
            className="inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wider"
            style={{ backgroundColor: 'var(--warning-bg, #FEF7E0)', color: 'var(--warning-text, #B26000)' }}
          >
            зомби
          </span>
        )}
      </span>
    );
  }
  if (key === 'next_activity_at') return <NextActivityCell deal={deal} />;
  if (def?.kind === 'money') return fmtMoney(v);
  if (def?.kind === 'date') return fmt(v);
  if (key === 'client_name' && v) return <span className="block max-w-[260px] truncate" title={v}>{v}</span>;
  return v ?? '—';
}

/** Перетаскивание колонки за заголовок (22.12). Мышь; на тач-экранах — стрелки в «Порядок колонок». */
interface HeadDrag { from: string | null; over: string | null; start: (k: string) => void; enter: (k: string) => void; drop: (k: string) => void; end: () => void }

function headDragProps(drag: HeadDrag | undefined, col: string) {
  if (!drag) return { className: '' };
  const hot = drag.over === col && drag.from !== null && drag.from !== col;
  return {
    draggable: true,
    title: 'Потяните, чтобы переставить колонку',
    'data-deal-col': col,
    onDragStart: (e: React.DragEvent) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', col); drag.start(col); },
    onDragOver: (e: React.DragEvent) => { if (drag.from) { e.preventDefault(); if (drag.over !== col) drag.enter(col); } },
    onDrop: (e: React.DragEvent) => { e.preventDefault(); drag.drop(col); },
    onDragEnd: drag.end,
    className: `${drag.from === col ? 'opacity-40' : ''} ${hot ? 'bg-[var(--color-bg-hover)] shadow-[inset_0_-2px_0_var(--color-accent)]' : ''}`,
  };
}

/** «Порядок колонок» — то же, что перетаскивание, но стрелками (телефон, клавиатура) + сброс. */
function ColumnOrderMenu({ cols, labelOf, onChange, onReset, custom, failed }: {
  cols: string[]; labelOf: (k: string) => string; onChange: (next: string[]) => void; onReset: () => void; custom: boolean; failed: boolean;
}) {
  const [open, setOpen] = useState(false);
  const btn = 'tap-target p-1 rounded text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-bg-hover)] disabled:opacity-30';
  return (
    <Popover open={open} onOpenChange={setOpen} align="start" className="w-72 max-w-[calc(100vw-16px)] p-1.5"
      trigger={<button type="button" aria-label="Порядок колонок" title="Порядок колонок" className="tap-target align-middle p-0.5 rounded text-[var(--color-text-muted)] hover:text-[var(--color-accent)]"><Columns3 size={13} /></button>}>
      <div className="flex items-center justify-between gap-2 px-2 py-1.5 text-xs">
        <span className="font-medium text-[var(--color-text)]">Порядок колонок</span>
        {custom && <button type="button" onClick={onReset} className="text-[var(--color-accent)] hover:underline">Сбросить</button>}
      </div>
      {failed && <p role="alert" className="px-2 pb-1 text-xs text-[var(--color-negative)]">Не сохранилось — попробуйте ещё раз</p>}
      <ul className="max-h-[50dvh] overflow-y-auto overflow-x-hidden">
        {cols.map((k, i) => (
          <li key={k} className="flex items-center gap-3 px-2 min-h-11 sm:min-h-8 text-sm text-[var(--color-text)]">
            <span className="flex-1 min-w-0 truncate">{labelOf(k)}</span>
            <button type="button" className={btn} disabled={i === 0} aria-label={`${labelOf(k)} — выше`} onClick={() => onChange(moveDealColumn(cols, k, cols[i - 1]))}><ArrowUp size={14} /></button>
            <button type="button" className={btn} disabled={i === cols.length - 1} aria-label={`${labelOf(k)} — ниже`} onClick={() => onChange(moveDealColumn(cols, k, cols[i + 1]))}><ArrowDown size={14} /></button>
          </li>
        ))}
      </ul>
      <p className="px-2 py-1.5 text-[11px] text-[var(--color-text-muted)]">Сохраняется на вашем аккаунте для всех отчётов. На компьютере колонку можно перетащить за заголовок.</p>
    </Popover>
  );
}

function SortHead({ label, col, align, sortKey, sortDir, onSort, drag }: {
  label: string; col: string; align?: 'left' | 'right'; sortKey?: string; sortDir?: 'asc' | 'desc'; onSort?: (k: string) => void; drag?: HeadDrag;
}) {
  const active = sortKey === col;
  const { className: dragCls, ...dragProps } = headDragProps(drag, col);
  return (
    <th {...dragProps} className={`px-3 py-2 font-medium text-[var(--color-text-muted)] whitespace-nowrap ${dragCls} ${align === 'right' ? 'text-right' : 'text-left'} ${onSort ? 'cursor-pointer select-none hover:text-[var(--color-text)]' : ''}`}
        onClick={onSort ? () => onSort(col) : undefined}>
      {label}{active && <span className="ml-0.5 text-[var(--color-accent)]">{sortDir === 'asc' ? '↑' : '↓'}</span>}
    </th>
  );
}

// export — переиспользуется карточкой заказчика (CustomerCard, правка владельца 07.09):
// блок «Сделки» там показывает те же даты стадий, что дрилл-даун отчёта.
export function DealsTable({ deals, fields, sortKey, sortDir, onSort, stickyHead, onDealOpen, tableScale = 1, showChat = true, mark, managerUnderName = false }: {
  deals: Deal[]; fields: string[]; sortKey?: string; sortDir?: 'asc' | 'desc'; onSort?: (k: string) => void; stickyHead?: boolean;
  onDealOpen?: (id: number) => void; tableScale?: number;
  /** Подсветить строки (красный фон + подсказка) — напр. «не прозвонены» в «Висяк мониторе». Без него — как было. */
  mark?: DealMark;
  /** Менеджер сделки второй строкой под названием (владелец 17.12, «Висяк монитор»: в списке по отделу/филиалу видно,
   *  чья сделка, и на телефоне без горизонтальной прокрутки — название первая колонка). По умолчанию — как было. */
  managerUnderName?: boolean;
  /** false — не запрашивать статусы чатов по сделкам (задача #6465, drill-down /today:
   *  страница анонимная, /api/deal-chats требует сессию — без этого флага список
   *  сделок безусловно бил по нему и сыпал 401 в консоль публичной страницы; кнопка
   *  «Сообщение менеджеру» там и не нужна). По умолчанию true — поведение остальных
   *  вызывающих (авторизованные экраны отчётов) не меняется. */
  showChat?: boolean;
}) {
  // «Товары КЦ» — колонка появляется сама, когда роут прислал отметки (kcGoods=1 / метрика).
  const showKc = deals.some(d => d.kc_goods !== undefined);
  // Набор колонок — из отчёта (`fields`), порядок — личный (22.12); не настраивал — порядок отчёта, «Товары КЦ» первой.
  const { saved, ready, save, failed } = useDealColumnOrder(showChat);
  const colKeys = orderDealColumns([...(showKc ? [KC_GOODS_COL] : []), ...fields.filter(k => DEAL_FIELDS.some(f => f.key === k))], saved);
  const colLabel = (k: string) => (k === KC_GOODS_COL ? 'Товары КЦ' : DEAL_FIELDS.find(f => f.key === k)?.label ?? k);
  const applyOrder = (next: string[]) => { if (next !== colKeys) save(mergeDealColumnOrder(next, saved)); };
  const [dragFrom, setDragFrom] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);
  const endDrag = () => { setDragFrom(null); setDragOver(null); };
  const drag: HeadDrag | undefined = ready && colKeys.length > 1 ? {
    from: dragFrom, over: dragOver, start: setDragFrom, enter: setDragOver, end: endDrag,
    drop: k => { if (dragFrom) applyOrder(moveDealColumn(colKeys, dragFrom, k)); endDrag(); },
  } : undefined;
  const { className: kcDragCls, ...kcDragProps } = headDragProps(drag, KC_GOODS_COL);

  // Статусы чатов по видимым сделкам (индикация кнопки «Сообщение»). 403 = права
  // нет — statuses остаётся null и кнопка не рендерится вовсе; refetchInterval
  // держит красную индикацию живой, пока дрилл-даун открыт.
  const chatIdsKey = useMemo(() => deals.map(d => d.deal_id).sort((a, b) => a - b).join(','), [deals]);
  const { data: chatData } = useQuery({
    queryKey: ['deal-chat-statuses', chatIdsKey],
    queryFn: async () => {
      const res = await fetch(`/api/deal-chats?dealIds=${chatIdsKey}`);
      if (!res.ok) return { statuses: null };
      return res.json() as Promise<{ statuses: ChatStatusMap }>;
    },
    enabled: deals.length > 0 && showChat,
    refetchInterval: 30_000,
    staleTime: 15_000,
  });
  const chatStatuses: ChatStatusMap | null = chatData?.statuses ?? null;
  const [chatDeal, setChatDeal] = useState<Deal | null>(null);
  // Задача по сделке (Задачник, 289): право + менеджер сделки в зоне (список /api/tasker/managers — тот же,
  // что у формы задачи; сервер проверяет canSeeManager ещё раз). На анонимных страницах (showChat=false) — нет.
  const canAssign = useCanAssignTasks(showChat);
  const { data: assignable } = useQuery({
    queryKey: ['tasker', 'managers'], queryFn: fetchAssignableManagers, enabled: canAssign, staleTime: 5 * 60_000, retry: false,
  });
  const assignableIds = useMemo(() => new Set((assignable ?? []).map(m => String(m.id))), [assignable]);
  const [taskDealIds, setTaskDealIds] = useState<number[] | null>(null);
  const onTask = canAssign && assignableIds.size ? (d: Deal) => setTaskDealIds([d.deal_id]) : undefined;
  // «Задача уже стоит» (09.12): открытые задачи по видимым сделкам — тем, кто может ставить задачи. Без права / ошибка
  // — null, кнопка как была. Ключ под префиксом 'tasker' — постановка/смена статуса в Задачнике его освежают.
  const qc = useQueryClient();
  const taskStatusKey = ['tasker', 'deal-task-status', chatIdsKey];
  const { data: taskStatus } = useQuery({
    queryKey: taskStatusKey,
    queryFn: () => fetchDealTaskStatus(deals.map(d => d.deal_id)),
    enabled: !!onTask && deals.length > 0,
    refetchInterval: 60_000,
    staleTime: 15_000,
  });
  const refreshTaskStatus = () => { void qc.invalidateQueries({ queryKey: ['tasker', 'deal-task-status'] }); };
  const [openTaskId, setOpenTaskId] = useState<number | null>(null);
  const [openBoardTaskId, setOpenBoardTaskId] = useState<number | null>(null);
  const taskOf = (id: number) => {
    if (!taskStatus) return undefined;
    const mark = taskStatus.tasks[id] ?? null;
    const past = taskStatus.past?.[id] ?? null;
    const boards = taskStatus.boards[id] ?? null;
    const items = taskStatus.items?.[id] ?? [];
    return items.length ? { status: { mark, past, boards, items }, onOpen: setOpenTaskId, onOpenBoard: setOpenBoardTaskId } : undefined;
  };
  // «Масштаб таблиц» ЛК (бриф 09.07, п.3): базовые 7px/12px (text-xs) масштабируются
  // ОБА на tableScale — тот же приём, что basePy/fontSize в ReportTable.tsx (line-height
  // text-xs — унитарный множитель, значит масштабируется вместе с fontSize сам), поэтому
  // 7px*2 + 16px(line-height) = 30px при tableScale=1 масштабируется пропорционально.
  const rowPy = `${7 * tableScale}px`;
  return (
    <div className={`overflow-x-auto bg-[var(--color-bg)] pl-6 py-1 ${stickyHead ? 'overflow-y-auto h-full' : ''}`}>
      {/* fontSize — инлайн-стиль НА САМОЙ <table> (не на обёртке div): именно так
          ReportTable.tsx перебивает text-xs класс тем же приёмом (инлайн-стиль на
          одном элементе с классом побеждает класс независимо от специфичности). */}
      <table
        className="w-full text-xs border-collapse"
        style={{ fontSize: `${12 * tableScale}px`, ['--deals-row-py' as string]: rowPy } as React.CSSProperties}
      >
        <thead className={stickyHead ? 'sticky top-0 z-10 bg-[var(--color-table-header)]' : undefined}>
          <tr className="bg-[var(--color-table-header)]">
            {/* Колонка «№» (п.6 правок 09.07/2) — порядковый номер видимой строки,
                отдельно от ID сделки (колонка «#» ниже — реальный ID из CRM). */}
            <th className="px-2 py-2 font-medium text-[var(--color-text-muted)] text-right whitespace-nowrap">
              {drag && <ColumnOrderMenu cols={colKeys} labelOf={colLabel} onChange={applyOrder} onReset={() => save(null)} custom={!!saved} failed={failed} />}
              {' '}№
            </th>
            <SortHead label="#" col="deal_id" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
            {colKeys.map(k => {
              if (k === KC_GOODS_COL) return <th key={k} {...kcDragProps} className={`px-3 py-2 font-medium text-[var(--color-text-muted)] text-left whitespace-nowrap ${kcDragCls}`}>Товары КЦ</th>;
              const c = DEAL_FIELDS.find(f => f.key === k)!;
              return <SortHead key={k} label={c.label} col={k} align={c.align} sortKey={sortKey} sortDir={sortDir} onSort={onSort} drag={drag} />;
            })}
            {/* Filler: absorbs remaining width so data columns pack left */}
            <th className="p-0 w-full" />
          </tr>
        </thead>
        <tbody>
          {deals.map((deal, i) => {
            const stageColor = dealStageColor(deal);
            const marked = !!mark?.ids.has(deal.deal_id);
            return (
            <tr key={deal.deal_id}
                onClick={onDealOpen ? () => onDealOpen(deal.deal_id) : undefined}
                title={[marked ? mark?.title : null, onDealOpen ? 'Открыть карточку сделки' : null].filter(Boolean).join(' · ') || undefined}
                data-marked={marked || undefined}
                className={`row-reveal border-t border-[var(--color-border)] hover:bg-[var(--color-table-row-hover)] ${onDealOpen ? 'cursor-pointer' : ''} ${marked ? 'bg-[color-mix(in_srgb,var(--color-negative)_12%,transparent)]' : i % 2 === 1 ? 'bg-[var(--color-table-stripe)]' : ''}`}>
              {/* py-[var(--deals-row-py)] (база 7px, не py-1.5=6px, правка 09.07 «строка →
                  30px»): text-xs (12px) даёт line-height ~16px (Tailwind
                  --text-xs--line-height: 1/0.75), 7+16+7=30 — та же высота строки, что и в
                  основной таблице отчёта (ReportTable.tsx). Масштабируется «Масштабом
                  таблиц» (см. rowPy выше) вместе с fontSize контейнера. */}
              <td className={`px-2 py-[var(--deals-row-py)] text-right text-[11px] tabular-nums whitespace-nowrap ${marked ? 'font-semibold text-[var(--color-negative)]' : 'text-[var(--color-text-muted)]'}`}>
                {i + 1}
              </td>
              <td className="px-5 py-[var(--deals-row-py)] text-[var(--color-text-muted)] whitespace-nowrap">
                {/* Полоска слева по текущей стадии сделки (тот же приём, что у строки
                    «Итого» основного отчёта — w-1 h-4 rounded-full); «в работе» — без
                    цвета, полоска прозрачна (сознательно, см. dealStageColor). */}
                <span className="flex items-center gap-1.5">
                  <span className="w-1 h-4 rounded-full flex-shrink-0" style={{ backgroundColor: stageColor ?? 'transparent' }} />
                  {deal.deal_id}
                </span>
              </td>
              {colKeys.map(k => {
                if (k === KC_GOODS_COL) return (
                  <td key={k} className="px-3 py-[var(--deals-row-py)] whitespace-nowrap">
                    <KcGoodsDealCell mark={deal.kc_goods} />
                  </td>
                );
                const c = DEAL_FIELDS.find(f => f.key === k)!;
                return (
                <td key={c.key}
                    className={`px-3 py-[var(--deals-row-py)] whitespace-nowrap ${c.align === 'right' ? 'text-right tabular-nums' : ''} ${c.kind !== 'text' ? 'text-[var(--color-text-muted)]' : ''} ${c.key === 'amount' ? 'font-medium !text-[var(--color-num,#000)]' : ''}`}>
                  {c.key === 'deal_name'
                    ? <>
                        <DealNameCell deal={deal} chat={chatStatuses !== null ? { map: chatStatuses, onOpen: setChatDeal } : null}
                          onTask={onTask && assignableIds.has(String(deal.manager_id)) ? onTask : undefined}
                          task={taskOf(deal.deal_id)} />
                        {managerUnderName && (
                          <span data-deal-manager className="block truncate max-w-[460px] text-[11px] text-[var(--color-text-muted)]">
                            {deal.manager_name || '—'}
                          </span>
                        )}
                      </>
                    : dealCell(deal, c.key)}
                </td>
                );
              })}
              <td className="p-0" />
            </tr>
            );
          })}
        </tbody>
      </table>
      {chatDeal && (
        <DealChatPanel
          dealId={chatDeal.deal_id}
          dealName={chatDeal.deal_name}
          managerName={chatDeal.manager_name}
          onClose={() => setChatDeal(null)}
        />
      )}
      {taskDealIds && <DealTaskDrawer open dealIds={taskDealIds} onClose={() => setTaskDealIds(null)} onCreated={refreshTaskStatus} />}
      {openTaskId !== null && <DealTaskOverlay taskId={openTaskId} onClose={() => { setOpenTaskId(null); refreshTaskStatus(); }} />}
      {openBoardTaskId !== null && <BoardTaskOverlay taskId={openBoardTaskId} onClose={() => setOpenBoardTaskId(null)} />}
    </div>
  );
}

// Итог живой выборки для полноэкранного «Разбора метрики» (MetricBreakdownModal,
// задача владельца 03.09): панель операнда сверяет «Итого выборки» с ячейкой
// отчёта, поэтому списки отдают агрегат наружу, а не только рисуют его в шапке.
export interface DrillTotals {
  /** Плоский список — сделки; клиентский дрилл — заказчики (сделки тогда в `deals`). */
  count: number;
  amount: number;
  deals?: number;
  /** Сколько строк реально пришло: сервер режет 1000 сделок / 500 заказчиков. */
  shown?: number;
  truncated?: boolean;
  /** Плоский список: у метрики нет правила населения (см. drillRules.ts) — сверять нечего. */
  noRule?: string;
  /**
   * Плоский список: что считает ЯЧЕЙКА. 'calls' — звонковые метрики: список —
   * сделки со звонком, ячейка — звонки, счётчики несравнимы (см. DrillRule.object).
   */
  unit?: 'deals' | 'calls' | 'activities';
  /**
   * Клиентский дрилл: сервер подменил население фолбэком «все отгрузки клиентов
   * периода» (у метрики нет точного правила) — итог с ячейкой не сверяется.
   */
  approxPopulation?: boolean;
}

// ── Плоский список сделок по готовому набору query-параметров ───────────────
// `fetchOverride` (задача 2546, дрилл-даун из графиков — features/charts/ui/*):
// когда список сделок выбирается не dimension-фильтром (`managerId`/
// `productGroup`/...), а явным набором deal_id, вычисленным на сервере (кривые
// «Вероятность продажи»/когорта «Созвонился→продажа» строятся по deal_events,
// не выразимы через query-параметры /api/reports/deals) — вместо GET по `query`
// используется переданный fetcher. `query` тогда не нужен; `fetchOverride.key`
// обязан включать всё, от чего зависит результат (иначе react-query не
// перезапросит список при смене корзины/фильтра).
export function DealsListBody({ query, fetchOverride, dealFields, onDealOpen, tableScale, emptyLabel, onTotals, showChat = true, mark, managerUnderName }: {
  query?: URLSearchParams;
  fetchOverride?: { key: unknown[]; fn: () => Promise<{ deals: Deal[]; total_count: number; total_amount: number }> };
  dealFields?: string[]; onDealOpen?: (id: number) => void; tableScale?: number; emptyLabel?: string;
  /**
   * Итог выборки наружу (см. DrillTotals) — при каждом приходе данных; null —
   * данных сейчас нет (новый запрос грузится или упал). Без null получатель
   * держал бы итог ПРЕДЫДУЩЕГО среза и сверял его с уже новой ячейкой.
   */
  onTotals?: (t: DrillTotals | null) => void;
  /** см. DealsTable — false на анонимных страницах (задача #6465). */
  showChat?: boolean;
  /** см. DealsTable — подсветка строк. */
  mark?: DealMark;
  /** см. DealsTable — менеджер второй строкой под названием. */
  managerUnderName?: boolean;
}) {
  const dealCols = dealFields ?? DEFAULT_DEAL_FIELDS;
  const [dealSort, setDealSort] = useState<DealSort>(null);
  // «Только несовпадения» (Товары КЦ в сделке): товары есть, а товара КЦ-категории среди них нет.
  const [kcOnlyMismatch, setKcOnlyMismatch] = useState(false);
  function onDealSort(k: string) {
    setDealSort(p => (p && p.key === k ? { key: k, dir: p.dir === 'asc' ? 'desc' : 'asc' } : { key: k, dir: 'asc' }));
  }
  const qs = query?.toString() ?? '';
  const { data, isLoading, error } = useQuery({
    queryKey: fetchOverride ? ['drill-deals-override', ...fetchOverride.key] : ['drill-deals-flat', qs],
    // r.ok обязателен (как в ClientDealsView): 401/400/500 роута отдают {error},
    // и без проверки это превращалось в deals=[] → «Итого: 0 сделок», а «Разбор
    // метрики» рисовал по нему красное «расходится на −N» — сбой сессии/сервера
    // предъявлялся как подтверждённое расхождение метрики (ревью 03.09).
    queryFn: fetchOverride ? fetchOverride.fn : async () => {
      const res = await fetch(`/api/reports/deals?${qs}`);
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.error) throw new Error(body?.error ?? `HTTP ${res.status}`);
      return body;
    },
  });
  const allDeals: Deal[] = data?.deals ?? [];
  const kcOn = !!(data as { kcGoods?: boolean } | undefined)?.kcGoods;
  const kcStats = useMemo(() => {
    if (!kcOn) return null;
    let match = 0, mismatch = 0, empty = 0;
    for (const d of allDeals) {
      const st = d.kc_goods?.status;
      if (st === 'match') match++; else if (st === 'no_products') empty++; else if (st) mismatch++;
    }
    return { match, mismatch, empty };
  }, [kcOn, allDeals]);
  const deals: Deal[] = kcOn && kcOnlyMismatch ? allDeals.filter(d => isKcMismatch(d.kc_goods)) : allDeals;
  // Задача #2369: «Итого» должно отражать ПОЛНУЮ выборку, а не только пришедший
  // список (бэк режет его LIMIT 1000, см. app/api/reports/deals/route.ts). Роут
  // теперь всегда отдаёт total_count/total_amount отдельным безлимитным агрегатом —
  // берём их. Фолбэк на reduce по списку — только если ответ старый (без полей),
  // например если фронт не успел обновиться синхронно с бэком.
  const hasTotals = data?.total_count != null && data?.total_amount != null;
  const totalCount  = hasTotals ? Number(data.total_count)  : allDeals.length;
  const totalAmount = hasTotals ? Number(data.total_amount) : allDeals.reduce((s, d) => s + (Number(d.amount) || 0), 0);
  const isTruncated = totalCount > allDeals.length;
  // noRule (аудит 02.09) — у метрики нет правила населения списком сделок:
  // либо объекта не существует (план/рейтинг/календарь), либо правило не
  // написано. Раньше в этом месте показывался ПРАВДОПОДОБНЫЙ, но чужой список
  // («сделки с любой активностью в периоде») — теперь честное объяснение.
  const noRule = (data as { noRule?: string } | undefined)?.noRule;
  const population = (data as { population?: 'calls' | 'activities' } | undefined)?.population;

  // До ранних return'ов — хук. Зависимость только от data: caller обязан
  // передавать стабильный колбэк (setState), иначе эффект зациклится. Пока
  // данных нет (смена ключа запроса, ошибка) — сообщаем null, а не молчим:
  // сброс из родителя по qs не годится, его эффект выполнился бы ПОЗЖЕ нашего
  // с новыми данными и затёр бы их.
  useEffect(() => {
    if (!onTotals) return;
    onTotals(data
      ? { count: totalCount, amount: totalAmount, shown: allDeals.length, truncated: isTruncated, noRule, unit: population === 'calls' ? 'calls' : population === 'activities' ? 'activities' : 'deals' }
      : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, onTotals]);

  if (error) {
    return <div className="p-10 text-center text-[var(--color-negative,#d33)] text-sm">Список сделок не загрузился: {error instanceof Error ? error.message : String(error)}</div>;
  }
  if (isLoading) {
    return <div className="p-6 space-y-3">{Array.from({ length: 8 }).map((_, i) => <div key={i} className="h-8 bg-[var(--color-border)] rounded animate-pulse" />)}</div>;
  }
  if (allDeals.length === 0) {
    if (noRule) {
      return (
        <div className="p-10 text-center text-sm text-[var(--color-text-muted)]">
          {noRule === 'no_deal_list'
            ? 'У этой метрики нет списка сделок: она считается не по сделкам (план, календарь, рейтинг или замороженный снапшот).'
            : 'Для этой метрики список сделок пока не определён — цифра в ячейке верна, а какие именно сделки в неё вошли, показать не можем.'}
        </div>
      );
    }
    return <div className="p-10 text-center text-[var(--color-text-muted)] text-sm">{emptyLabel ?? 'Нет сделок за выбранный период'}</div>;
  }
  return (
    <div className="h-full flex flex-col">
      <div className="px-6 py-2 text-xs text-[var(--color-text-muted)] border-b border-[var(--color-border)] shrink-0">
        {/* «Итого: N сделок» (п.7 правок 09.07/2) вместо голого счётчика — склонение
            см. dealsCountLabel. Итог теперь из безлимитного агрегата (total_count/
            total_amount), не из reduce по обрезанному списку (#2369). */}
        {`Итого: ${dealsCountLabel(totalCount)}`} · {fmtMoney(totalAmount)}
        {/* Сколько из выборки — зомби (режим пачек): счёт по загруженным строкам,
            поэтому при обрезке списка показываем «минимум» (правка владельца 28.09). */}
        {deals.some(d => d.is_zombie) && (
          <span className="ml-2 text-[var(--color-text-muted)]">
            · зомби: {isTruncated ? 'от ' : ''}{deals.filter(d => d.is_zombie).length}
          </span>
        )}
        {isTruncated && (
          <span className="ml-2 text-[var(--color-text-muted)]">
            (показаны первые {allDeals.length} из {totalCount})
          </span>
        )}
      </div>
      {kcStats && (
        <div className="px-6 py-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs border-b border-[var(--color-border)] shrink-0">
          <span className="text-[var(--color-text-muted)]">
            Товары КЦ{isTruncated ? ' (в показанных)' : ''}:{' '}
            <span className="text-[var(--color-positive)]">есть {kcStats.match}</span> ·{' '}
            <span className="text-[var(--color-negative)]">нет {kcStats.mismatch}</span> · товаров нет {kcStats.empty}
          </span>
          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none min-h-11 sm:min-h-0">
            <input type="checkbox" className="accent-[var(--color-accent)]" checked={kcOnlyMismatch}
              onChange={e => setKcOnlyMismatch(e.target.checked)} />
            только несовпадения
          </label>
        </div>
      )}
      <div className="flex-1 overflow-hidden">
        {deals.length === 0
          ? <div className="p-10 text-center text-[var(--color-text-muted)] text-sm">Несовпадений нет</div>
          : <DealsTable deals={sortDealsBy(deals, dealSort)} fields={dealCols} sortKey={dealSort?.key} sortDir={dealSort?.dir} onSort={onDealSort} stickyHead onDealOpen={onDealOpen} tableScale={tableScale} showChat={showChat} mark={mark} managerUnderName={managerUnderName} />}
      </div>
    </div>
  );
}

// Общие query-параметры дрилл-даун сделок. ВАЖНО: фильтр отделов передаётся всегда
// (отчёт применяет его к цифрам — сделки обязаны совпадать); тип аккаунтов — только
// для отчёта по менеджерам (в остальных отчётах движок его игнорирует).
function baseDealParams(p: Pick<Props, 'period' | 'dealScope' | 'clientType' | 'productGroupMode' | 'departmentIds' | 'accountType' | 'dimensionType' | 'periodDimension' | 'dealFilters' | 'batch'>): Record<string, string> {
  return {
    from: p.period.from.toISOString(),
    to: p.period.to.toISOString(),
    scope: p.dealScope,
    productGroupMode: p.productGroupMode,
    ...(p.clientType ? { clientType: p.clientType } : {}),
    // Маркетинговые отчёты фильтруются по отделам с 27.10 — departmentIds и для них.
    ...(p.departmentIds?.length ? { departmentIds: p.departmentIds.join(',') } : {}),
    // Тип аккаунтов — там, где срез отчёта менеджерский: «по менеджерам» и
    // «по периодам» в менеджерском разрезе (иначе список сделок бакета шире
    // цифры в ячейке ровно на сделки логистов).
    ...((p.dimensionType === 'manager' || (p.dimensionType === 'period' && p.periodDimension !== 'product-groups'))
      && p.accountType && p.accountType !== 'all' ? { accountType: p.accountType } : {}),
    // «Фильтр сделок» отчёта (задача 07.08) — ЕДИНАЯ точка для всех трёх сборщиков
    // параметров дрилл-дауна (плоский список, суб-дрилл, мини-отчёт). Живой баг с
    // прода: в ячейке 9 сделок, а по клику открывались все 17 — агрегат фильтр
    // применял, а список сделок нет. Добавлять фильтр в каждый сборщик по
    // отдельности нельзя: следующий забудут ровно так же.
    ...(p.dealFilters?.length ? { dealFilters: JSON.stringify(p.dealFilters) } : {}),
    // Режим «Последние N закрытых сделок» (ТЗ владельца 28.09): без этих двух
    // параметров список показывал бы сделки ПЕРИОДА, а ячейка считалась по пачке —
    // ровно тот разрыв, из-за которого дрилл и заводился (см. комментарий про
    // «Фильтр сделок» выше: единая точка, чтобы следующий сборщик не забыл).
    ...(p.batch ? { batchSize: String(p.batch.size), batchZombies: p.batch.useZombies ? '1' : '0' } : {}),
    // «Товары КЦ в сделке» (миграция 325): в режиме «Категория КЦ» у каждой сделки — отметка, есть
    // ли среди позиций товар её КЦ-категории. В разбивке самой метрики роут считает её всегда.
    ...(p.productGroupMode === 'kc' ? { kcGoods: '1' } : {}),
  };
}

// ── Клиентский дрилл: заказчики со свёрнутыми сделками (задача 17.08) ───────
// Для метрик раздела «Клиенты»/когорт плоский список сделок бесполезен (у них нет
// date_field каталога — фильтр не применялся, показывались ВСЕ сделки периода).
// Здесь строки — заказчики, свёрнутые по умолчанию; раскрытие показывает ровно те
// сделки, из которых сложилось число ячейки (LTV-90 → отгрузки когорты в 90 дней
// от первой). Население восстанавливает /api/reports/client-deals теми же
// правилами, что движок метрик, — суммы сходятся с ячейкой.
interface ClientDrillDealRow {
  dealId: number; dealName: string | null; amount: number;
  deliveredAt: string | null; managerId: string | null; groupName: string | null;
}
interface ClientDrillCustomerRow {
  contactId: string; name: string; dealsCount: number; amount: number; deals: ClientDrillDealRow[];
}
// Экспортированное подмножество Props: клиентский вид переиспользует «Разбор
// метрики» (MetricBreakdownModal), которому весь контракт дровера (metricIds,
// onClose, настройки мини-отчёта) не нужен.
export type ClientDealsViewProps = Pick<Props,
  'target' | 'dimensionType' | 'period' | 'dealScope' | 'clientType' | 'productGroupMode' | 'departmentIds' | 'dealFilters' | 'onDealOpen'
> & {
  grouped?: boolean;
  /** Итог выборки наружу (см. DrillTotals): count — заказчики, deals — сделки; null — данных нет. */
  onTotals?: (t: DrillTotals | null) => void;
};
export function ClientDealsView({ target, dimensionType, period, dealScope, clientType, productGroupMode, departmentIds, onDealOpen, dealFilters, grouped = true, onTotals }: ClientDealsViewProps) {
  const [openIds, setOpenIds] = useState<Set<string>>(new Set());
  // Карточка заказчика по клику на имя (задача 17.08). Отдаём сырой contact_id —
  // правильный ключ (юр-сделки: k/x, не c!) и менеджера-владельца (по последней
  // сделке клиента) считает /api/customers/resolve, см. CustomerCardLoader.
  const [openCustomer, setOpenCustomer] = useState<string | null>(null);
  const dimension =
    target.kind === 'total' ? 'total'
    : dimensionType === 'period' ? 'period'
    : dimensionType === 'product-group' ? 'product-group'
    : 'manager';
  const params = new URLSearchParams({
    // '__row__' — клик по строке/итогу без конкретной метрики: сервер разворачивает
    // в население «все отгрузки клиентов периода» (фолбэк, см. client-deals route).
    metricId: target.metricId ?? '__row__',
    from: period.from.toISOString(),
    to: period.to.toISOString(),
    dimension,
    scope: dealScope,
    productGroupMode,
    ...(clientType ? { clientType } : {}),
    ...(target.kind === 'managers' ? { dimValues: target.id } : dimension !== 'total' && dimension !== 'period' ? { dimValue: target.id } : {}),
    ...(dimension === 'manager' && target.kind !== 'managers' ? { dimValue: target.id } : {}),
    ...(departmentIds?.length ? { departmentIds: departmentIds.join(',') } : {}),
    ...(dealFilters?.length ? { dealFilters: JSON.stringify(dealFilters) } : {}),
  });
  const qs = params.toString();
  const { data, isLoading, error } = useQuery<{ customers: ClientDrillCustomerRow[]; totalCustomers: number; totalDeals: number; totalAmount: number; truncated: boolean; populationMetricId?: string }>({
    queryKey: ['client-drill', qs],
    // r.ok обязателен: 400 роута («метрика не поддерживает клиентский дрилл»)
    // раньше молча превращался в {error} → customers=[] → «Нет заказчиков» —
    // человек видел ложную пустоту вместо настоящей причины (баг-репорт 24.08).
    queryFn: async () => {
      const res = await fetch(`/api/reports/client-deals?${qs}`);
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? `HTTP ${res.status}`);
      }
      return res.json();
    },
  });

  // Итог наружу для «Разбора метрики» — до ранних return'ов (правила хуков).
  // null, пока данных нет (см. DealsListBody). approxPopulation — сервер построил
  // население не по правилу метрики, а фолбэком (populationMetricId ≠ metricId).
  useEffect(() => {
    if (!onTotals) return;
    onTotals(data
      ? {
        count: data.totalCustomers, deals: data.totalDeals, amount: data.totalAmount,
        shown: data.customers.length, truncated: data.truncated,
        approxPopulation: data.populationMetricId !== undefined && data.populationMetricId !== target.metricId,
      }
      : null);
  }, [data, onTotals, target.metricId]);

  if (error) {
    return <div className="p-10 text-center text-[var(--color-negative,#d33)] text-sm">Дрилл-даун не открылся: {String(error instanceof Error ? error.message : error)}</div>;
  }
  if (isLoading) {
    return <div className="p-6 space-y-3">{Array.from({ length: 8 }).map((_, i) => <div key={i} className="h-8 bg-[var(--color-border)] rounded animate-pulse" />)}</div>;
  }
  const customers = data?.customers ?? [];
  if (customers.length === 0) {
    return <div className="p-10 text-center text-[var(--color-text-muted)] text-sm">Нет заказчиков по этой метрике за период</div>;
  }
  const toggle = (id: string) => setOpenIds(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  return (
    <div className="h-full flex flex-col">
      <div className="px-4 sm:px-6 py-2 text-xs text-[var(--color-text-muted)] border-b border-[var(--color-border)] shrink-0">
        Итого: {data!.totalCustomers.toLocaleString('ru-RU')} заказчиков · {dealsCountLabel(data!.totalDeals)} · {fmtMoney(data!.totalAmount)}
        {data!.truncated && <span className="ml-2">(показаны первые {customers.length} по сумме)</span>}
      </div>
      <div className="flex-1 overflow-y-auto">
        {/* «Группировка: Нет» — те же сделки плоским списком с колонкой заказчика
            (правка владельца 17.08: тумблер дрилла группирует/разгруппирует по
            заказчикам). Население ТО ЖЕ — меняется только вид. */}
        {!grouped && customers.flatMap(c => c.deals.map(d => ({ c, d })))
          .sort((a, b) => (b.d.deliveredAt ?? '').localeCompare(a.d.deliveredAt ?? ''))
          .map(({ c, d }) => (
            <div key={d.dealId} className="flex items-center gap-2 px-4 sm:px-6 py-1.5 border-b border-[var(--color-border)] hover:bg-[var(--color-bg-hover)] transition-colors">
              <span className="shrink-0 text-xs text-[var(--color-text-muted)] tabular-nums w-20">
                {d.deliveredAt ? format(new Date(d.deliveredAt), 'd MMM yy', { locale: ru }) : '—'}
              </span>
              <button onClick={() => onDealOpen?.(d.dealId)} className="shrink-0 text-xs font-mono text-[var(--color-accent)] hover:underline">#{d.dealId}</button>
              <button onClick={() => onDealOpen?.(d.dealId)} className="flex-1 min-w-0 text-left text-xs text-[var(--color-text)] truncate hover:underline">{d.dealName ?? '—'}</button>
              <button
                onClick={() => setOpenCustomer(c.contactId)}
                className="shrink-0 max-w-[180px] text-xs text-[var(--color-accent)] hover:underline truncate"
                title="Открыть карточку заказчика"
              >{c.name}</button>
              <span className="shrink-0 text-xs text-[var(--color-text)] whitespace-nowrap tabular-nums">{fmtMoney(d.amount)}</span>
            </div>
          ))}
        {grouped && customers.map(c => {
          const open = openIds.has(c.contactId);
          return (
            <div key={c.contactId} className="border-b border-[var(--color-border)]">
              {/* div, не button: внутри — кнопка-имя (вложенные кнопки невалидны). */}
              <div
                role="button"
                tabIndex={0}
                onClick={() => toggle(c.contactId)}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(c.contactId); } }}
                className="w-full min-h-11 flex items-center gap-2 px-4 sm:px-6 py-2 text-left cursor-pointer hover:bg-[var(--color-bg-hover)] transition-colors"
              >
                <span className="text-[var(--color-text-muted)] shrink-0">
                  {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </span>
                {/* Имя — в карточку заказчика (задача 17.08: «контакт сам по себе не
                    кликабельный»). Менеджер для доступа — с первой сделки строки. */}
                <button
                  onClick={e => { e.stopPropagation(); setOpenCustomer(c.contactId); }}
                  className="flex-1 min-w-0 text-left text-sm text-[var(--color-accent)] hover:underline truncate"
                  title="Открыть карточку заказчика"
                >{c.name}</button>
                <span className="shrink-0 text-xs text-[var(--color-text-muted)] whitespace-nowrap">{dealsCountLabel(c.dealsCount)}</span>
                <span className="shrink-0 text-sm text-[var(--color-text)] font-medium whitespace-nowrap tabular-nums">{fmtMoney(c.amount)}</span>
              </div>
              {open && (
                <div className="pb-2">
                  {c.deals.map(d => (
                    <button
                      key={d.dealId}
                      onClick={() => onDealOpen?.(d.dealId)}
                      className="w-full flex items-center gap-2 pl-10 sm:pl-12 pr-4 sm:pr-6 py-1.5 text-left hover:bg-[var(--color-bg-hover)] transition-colors"
                    >
                      <span className="shrink-0 text-xs text-[var(--color-text-muted)] tabular-nums w-20">
                        {d.deliveredAt ? format(new Date(d.deliveredAt), 'd MMM yy', { locale: ru }) : '—'}
                      </span>
                      <span className="shrink-0 text-xs font-mono text-[var(--color-accent)]">#{d.dealId}</span>
                      <span className="flex-1 min-w-0 text-xs text-[var(--color-text)] truncate">{d.dealName ?? '—'}</span>
                      <span className="shrink-0 text-xs text-[var(--color-text)] whitespace-nowrap tabular-nums">{fmtMoney(d.amount)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {openCustomer && (
        <CustomerCardLoader
          contactId={openCustomer}
          onClose={() => setOpenCustomer(null)}
          zIndex={80}
        />
      )}
    </div>
  );
}

// ── Flat deals view (grouping off / metric-filtered drill / group targets) ──
function flatDealQuery({ target, dimensionType, periodDimension, period, dealScope, clientType, productGroupMode, sourceDimension, departmentIds, accountType, dealFilters, batch }: Props): URLSearchParams {
  // Групповые цели: отдел → teamId; филиал → менеджерское измерение branch;
  // «Итого» → весь срез (фильтры отчёта по отделам/типу аккаунтов — в baseDealParams)
  // Секция «По проекту / типу / виду» — тоже kind 'team', но отбор по источникам, а не по отделу.
  const dimensionParams: Record<string, string> =
    target.kind === 'team' && splitAttrRowId(target.id).attr ? { sourceDim: sourceDimension ?? 'brand', sourceVal: target.id }
    : target.kind === 'team'   ? { teamId: target.id }
    : target.kind === 'branch' ? { sourceDim: 'branch', sourceVal: target.id }
    : target.kind === 'total'  ? { all: '1' }
    // Пользовательская группа (задача 2653, этап 2): id = список id участников
    // через запятую — объединение их сделок (менеджеры / товарные группы).
    : target.kind === 'managers' ? { managerIds: target.id }
    : target.kind === 'productGroups' ? { productGroups: target.id }
    // Бакет времени: сам по себе он не режет сделки по сущности — окно уже
    // сужено до его границ в `period`, берём весь срез внутри него.
    : dimensionType === 'period' ? { all: '1' }
    : dimensionType === 'client' ? { contactId: target.id }
    : dimensionType === 'manager' ? { managerId: target.id }
    : dimensionType === 'source' ? sourceRowDealParams(sourceDimension ?? 'brand', target.id)
    : productGroupRowDealParams(target.id);
  const params = new URLSearchParams({
    ...baseDealParams({ period, dealScope, clientType, productGroupMode, departmentIds, accountType, dimensionType, periodDimension, dealFilters, batch }),
    ...dimensionParams,
    ...(target.metricId ? { metricFilter: target.metricId } : {}),
  });
  return params;
}

function FlatDealsView(props: Props) {
  return <DealsListBody query={flatDealQuery(props)} dealFields={props.dealFields} onDealOpen={props.onDealOpen} tableScale={props.tableScale} />;
}

// ── Суб-дрилл: сделки по паре «цель × строка мини-отчёта» + метрика ─────────
function SubDealsView(props: Props & { sub: SubDrill; onBack: () => void }) {
  const { sub, onBack, period, dealScope, clientType, productGroupMode, departmentIds, accountType, dimensionType, dealFields, onDealOpen, tableScale, dealFilters } = props;
  const params = new URLSearchParams({
    ...baseDealParams({ period, dealScope, clientType, productGroupMode, departmentIds, accountType, dimensionType, periodDimension: props.periodDimension, dealFilters, batch: props.batch }),
    ...(sub.managerId ? { managerId: sub.managerId } : {}),
    ...(sub.productGroup !== undefined ? { productGroup: sub.productGroup } : {}),
    ...(sub.sourceDim && sub.sourceVal !== undefined ? { sourceDim: sub.sourceDim, sourceVal: sub.sourceVal } : {}),
    ...(sub.teamId ? { teamId: sub.teamId } : {}),
    // «Итого» бакета: строка мини-отчёта не выбрана, сущностного фильтра нет —
    // /api/reports/deals требует хотя бы одно измерение, для этого случая all=1
    // (окно уже сужено до границ бакета в `period`).
    ...(dimensionType === 'period' && !sub.managerId && sub.productGroup === undefined ? { all: '1' } : {}),
    metricFilter: sub.metricId,
  });
  return (
    <div className="h-full flex flex-col">
      <div className="flex items-center gap-2 px-4 sm:px-6 py-2 border-b border-[var(--color-border)] bg-[var(--color-bg-surface)] shrink-0">
        <button onClick={onBack} className="tap-target flex items-center gap-1 text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors">
          <ArrowLeft size={14} /> Назад
        </button>
        <span className="text-sm font-medium text-[var(--color-text)] truncate">{sub.rowName}</span>
        <span className="px-2 py-0.5 text-[11px] rounded-full bg-[color-mix(in_srgb,var(--color-accent)_12%,transparent)] text-[var(--color-accent)] shrink-0">
          {sub.metricName ?? sub.metricId}
        </span>
      </div>
      <div className="flex-1 overflow-hidden">
        <DealsListBody query={params} dealFields={dealFields} onDealOpen={onDealOpen} tableScale={tableScale} />
      </div>
    </div>
  );
}

// ── Мини-отчёт дрилл-дауна ───────────────────────────────────────────────────
// Одна таблица на все три типа цели (менеджер / товарная группа / источник):
// рендерится тем же ReportTable, что и основной отчёт, — со всеми настройками
// метрик (тепловая карта, подсветки, режимы сравнения, десятичные, акценты).

// Тип сортировки мини-отчёта (2-й уровень drill-down) — поднят в DrilldownDrawer
// (см. MiniReportSort ниже), чтобы переживать переход на суб-дрилл (3-й уровень,
// задача #2388: клик по цифре размонтирует MiniReport — sub ? <SubDealsView/> :
// <MiniReport/> — и локальный useState сортировки терялся при возврате «назад»).
type MiniReportSort = { key: string | null; dir: 'asc' | 'desc' };

// ── Группировка мини-отчёта дрилл-дауна (задача #2390, переделка #2385) ─────
// #2385 ошибочно применил переключатель «Без групп./По отделу/По филиалу/Итого» к
// ПЛОСКОМУ списку сделок (см. DealsListBody выше — та группировка убрана, список
// сделок снова как до #2385). Правильный уровень — ТАБЛИЦА МЕНЕДЖЕРОВ мини-отчёта:
// секции отделов/филиалов, свёрнутые по умолчанию, разворачиваются в строки
// менеджеров, строка менеджера дальше разворачивается в сделки (как уже было).
// Логика честной агрегации 1-в-1 зеркалит applyClientGrouping/aggregateGroupDeltas
// из SalesReportPage.tsx (верхний уровень отчёта) — тот же фолбэк 'Без отдела'/'СПб',
// тот же порядок групп «по первому появлению» в уже отсортированных строках (группы
// естественно идут по убыванию активной колонки сортировки — см. compareRows/
// sortGroupChildren в ReportTable.tsx, они пересортировывают И группы, И их children
// той же колонкой). Рендерится тем же ReportTable, что и верхний уровень (isGroup/
// children уже поддержаны компонентом, включая свёрнутость по умолчанию — grouping
// prop, needCollapseRef).
interface MiniGroupRow extends RowDeltas {
  teamId?: string | null;
  branchName?: string | null;
}

function aggregateMiniGroupDeltas(members: MiniGroupRow[], metrics: Metric[]): MiniGroupRow['deltas'] {
  const ids = new Set<string>();
  for (const r of members) for (const id of Object.keys(r.deltas)) ids.add(id);
  const byId = new Map(metrics.map(m => [m.id, m]));

  const sumsCur: Record<string, number | null> = {};
  const sumsCmp: Record<string, number | null> = {};
  for (const id of ids) {
    if (byId.get(id)?.metricType === 'calculated') continue;
    let cur: number | null = null, cmp: number | null = null;
    for (const r of members) {
      const d = r.deltas[id];
      if (!d) continue;
      if (d.current !== null) cur = (cur ?? 0) + d.current;
      if (d.comparison !== null) cmp = (cmp ?? 0) + d.comparison;
    }
    sumsCur[id] = cur;
    sumsCmp[id] = cmp;
  }

  const calc = metrics.filter(m => m.metricType === 'calculated' && ids.has(m.id));
  const cur = computeCalculated(sumsCur, calc);
  const cmp = computeCalculated(sumsCmp, calc);

  const deltas: MiniGroupRow['deltas'] = {};
  for (const id of ids) {
    const c = cur[id] ?? null, p = cmp[id] ?? null;
    const delta = c !== null && p !== null ? c - p : null;
    const deltaPct = delta === null || p === null || p === 0 ? null : (delta / p) * 100;
    deltas[id] = { current: c, comparison: p, delta, deltaPct };
  }
  return deltas;
}

function applyMiniGrouping(rows: MiniGroupRow[], grouping: Grouping, metrics: Metric[]): MiniGroupRow[] {
  if (grouping === 'none') return rows;

  if (grouping === 'total') {
    return [{
      dimensionId: '__total__', dimensionName: 'Итого', teamName: null,
      deltas: aggregateMiniGroupDeltas(rows, metrics), isGroup: true, children: rows,
    }];
  }

  if (grouping === 'branch') {
    // Задача #2390 (AC1): секция филиала разворачивается СРАЗУ в строки менеджеров
    // (не через промежуточный подытог отдела, как это сделано на верхнем уровне
    // отчёта в SalesReportPage.applyClientGrouping, — там branch→team-подытог→[конец],
    // без раскрытия до менеджера; для мини-отчёта дрилл-дауна ТЗ требует именно
    // «секция→менеджеры→сделки», поэтому структура здесь плоская: branch→managers).
    const order: string[] = [];
    const groups = new Map<string, MiniGroupRow[]>();
    for (const row of rows) {
      const key = row.branchName ?? 'СПб'; // правило: не Москва и не Краснодар → СПб
      if (!groups.has(key)) { groups.set(key, []); order.push(key); }
      groups.get(key)!.push(row);
    }
    return order.map(branch => {
      const members = groups.get(branch)!;
      return {
        dimensionId: `__branch__${branch}`,
        // Display-слой: «СПб»→«Санкт-Петербург» и т.п. — ключ dimensionId/branchName
        // остаётся сырым.
        dimensionName: branchLabel(branch),
        teamId: null,
        teamName: null,
        branchName: branch,
        deltas: aggregateMiniGroupDeltas(members, metrics),
        isGroup: true,
        children: members,
      };
    });
  }

  // grouping === 'team'
  const order: string[] = [];
  const groups = new Map<string, MiniGroupRow[]>();
  for (const row of rows) {
    const key = row.teamId ?? '__no_team__';
    if (!groups.has(key)) { groups.set(key, []); order.push(key); }
    groups.get(key)!.push(row);
  }
  return order.map(key => {
    const members = groups.get(key)!;
    const name = members[0]?.teamName ?? 'Без отдела';
    return {
      dimensionId: `__team__${key}`,
      dimensionName: name,
      teamId: key,
      teamName: name,
      deltas: aggregateMiniGroupDeltas(members, metrics),
      isGroup: true,
      children: members,
    };
  });
}

function MiniReport(props: Props & { onCellDrill: (s: SubDrill) => void; sort: MiniReportSort; onSortChange: (s: MiniReportSort) => void }) {
  const {
    target, dimensionType, periodDimension, period, comparison, dealScope, clientType, productGroupMode,
    metricIds, departmentIds, accountType, dealFields, sourceDimension, drilldownDimension,
    onDealOpen, onCellDrill, sort, onSortChange, dealFilters, onRowTask, rowTaskCaps,
  } = props;
  // «По периодам»: строки мини-отчёта — менеджеры (дефолт) или товарные группы.
  const periodRowsAreManagers = periodDimension !== 'product-groups';
  const dealCols = dealFields ?? DEFAULT_DEAL_FIELDS;
  const mainDim = sourceDimension ?? 'brand';
  const srcRow = splitSourceRowId(target.id);
  const dim: DrilldownDimension = drilldownDimension ?? 'contact_type';

  const [expanded, setExpanded] = useState<Set<string>>(new Set()); // all collapsed by default
  const [dealSort, setDealSort] = useState<DealSort>(null);
  function onDealSort(k: string) {
    setDealSort(p => (p && p.key === k ? { key: k, dir: p.dir === 'asc' ? 'desc' : 'asc' } : { key: k, dir: 'asc' }));
  }

  // Группировка секций мини-отчёта (задача #2390) — «Без групп.» по умолчанию,
  // поведение таблицы менеджеров не меняется, пока пользователь явно не переключит.
  // Применимо только там, где строки мини-отчёта — МЕНЕДЖЕРЫ: отчёт «по товарным
  // группам» (target=товарная группа, rows=менеджеры) и маркетинговый дрилл-даун с
  // разбивкой «Менеджер» (dim==='manager', reportSlug 'by-managers'); в остальных
  // случаях (target=менеджер → rows=товарные группы; прочие маркетинговые разбивки)
  // у строк нет team/branch — селектор скрыт, поведение как раньше.
  const [miniGrouping, setMiniGrouping] = useState<Grouping>('none');
  const rowsAreManagers = dimensionType === 'product-group'
    || (dimensionType === 'source' && dim === 'manager')
    || (dimensionType === 'period' && periodRowsAreManagers);

  const fromIso = period.from.toISOString();
  const toIso   = period.to.toISOString();
  // Реальный период сравнения — чтобы режимы сравнения (компакт/полный) показывали
  // настоящие дельты, как в основном отчёте.
  const cmpFromIso = (comparison ?? period).from.toISOString();
  const cmpToIso   = (comparison ?? period).to.toISOString();

  const runBody =
    // Бакет времени: сущностного фильтра нет, весь срез за окно бакета —
    // это ровно обычный отчёт «по менеджерам»/«по товарным группам», просто
    // за узкий период. accountType передаём явно: в основной таблице охват
    // строки-бакета такой же (см. byPeriods.ts, dimension='managers').
    dimensionType === 'period' ? {
      reportSlug: periodRowsAreManagers ? 'by-managers' : 'by-product-groups',
      productGroupMode,
      departmentIds: departmentIds?.length ? departmentIds : undefined,
      ...(periodRowsAreManagers ? { accountType: accountType ?? 'all' } : {}),
    } :
    dimensionType === 'manager' ? {
      reportSlug: 'by-product-groups',
      managerId: target.id,
      productGroupMode,
    } : dimensionType === 'product-group' ? {
      reportSlug: 'by-managers',
      // Строка «группа × отдел» (группировка по отделу/филиалу): менеджеры ЭТОГО отдела по ЭТОЙ группе.
      productGroupId: srcRow.value,
      ...(srcRow.teamId ? { teamId: srcRow.teamId } : {}),
      productGroupMode,
      departmentIds: departmentIds?.length ? departmentIds : undefined,
    } : {
      reportSlug: dim === 'manager' ? 'by-managers' : 'by-sources',
      sourceDimension: dim === 'manager' ? undefined : dim,
      sourceFilter: { dimension: mainDim, value: srcRow.value },
      // Отдел строки (группировка по отделам) и фильтр «Отделы» отчёта режут и мини-отчёт.
      ...(srcRow.teamId ? { teamId: srcRow.teamId } : {}),
      departmentIds: departmentIds?.length ? departmentIds : undefined,
    };

  const { data: runData, isLoading } = useQuery({
    // dealFilters — и в ключе, и в теле: без ключа React Query отдал бы
    // закэшированный НЕотфильтрованный мини-отчёт при смене фильтра.
    queryKey: ['drill-mini', dimensionType, periodDimension, dim, target.id, fromIso, toIso, cmpFromIso, cmpToIso, dealScope, clientType, productGroupMode, metricIds, departmentIds, accountType, dealFilters],
    queryFn: async () => {
      const res = await fetch('/api/reports/run', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...runBody,
          period: { from: fromIso, to: toIso },
          comparisonPeriod: { from: cmpFromIso, to: cmpToIso },
          metricIds,
          dealScope,
          clientType,
          dealFilters: dealFilters?.length ? dealFilters : undefined,
          compOnlyRows: true,
        }),
      });
      if (!res.ok) throw new Error(await res.text());
      return res.json();
    },
  });

  // Сделки цели (без фильтра по метрике) — для раскрытия строк мини-отчёта
  const dealParams = new URLSearchParams({
    ...baseDealParams(props),
    ...(dimensionType === 'period' ? { all: '1' }
      : dimensionType === 'manager' ? { managerId: target.id }
      : dimensionType === 'product-group' ? productGroupRowDealParams(target.id)
      : sourceRowDealParams(mainDim, target.id)),
  });
  const { data: dealData } = useQuery({
    queryKey: ['drill-mini-deals', dimensionType, periodDimension, mainDim, target.id, fromIso, toIso, dealScope, clientType, productGroupMode, departmentIds, accountType, dealFilters],
    queryFn: () => fetch(`/api/reports/deals?${dealParams}`).then(r => r.json()),
  });

  // Справочник источников + карта менеджер→филиал — раскладка сделок по второй
  // сущности маркетингового дрилл-дауна
  const { data: srcCatalog } = useMarketingCatalog(dimensionType === 'source' && dim !== 'manager');
  const srcMap = useMemo(() => new Map((srcCatalog?.sources ?? []).map(s => [s.source_id, s])), [srcCatalog]);
  const mgrBranches = useMemo(() => srcCatalog?.managerBranches ?? {}, [srcCatalog]);
  // Группировка «Ещё → Источники» (`g:<id>`): source_id → название группы. Старый разрез,
  // заменённый группировкой (миграция 242), раскладывается по ней же — как на сервере.
  const { labelOf: dimLabelOf, canonicalOf } = useSourceDimensionOptions(true);
  const dimC = canonicalOf(dim);
  const customAssign = useMemo(
    () => (isCustomDimension(dimC) ? srcCatalog?.groupings?.find(g => g.key === dimC)?.assign : undefined) ?? null,
    [srcCatalog, dimC],
  );

  const metrics: Metric[] = runData?.metrics ?? [];
  // Строки «только в прошлом периоде» (баг 22.12) — только когда «Пред.» видно, как в основном отчёте.
  const showsComparison = (props.comparisonDisplay ?? 'current') !== 'current'
    || Object.values(props.metricDisplayModes ?? {}).some(v => v !== 'current');
  const rawRows: MiniGroupRow[] = useMemo(
    () => ((runData?.rows ?? []) as (MiniGroupRow & { compOnly?: boolean })[]).filter(r => showsComparison || !r.compOnly),
    [runData, showsComparison]);
  const totals: Record<string, TotalsMetricValue> | null = runData?.totals ?? null;
  const deals: Deal[] = dealData?.deals ?? [];

  // Ключ бакета сделки = dimensionId (или dimensionName для товарных групп) строки
  // Строки-товарные-группы сопоставляются со сделками ПО ИМЕНИ (product_group_display),
  // строки-менеджеры — по id. У бакета это зависит от выбранного разреза.
  const rowsAreProductGroups = dimensionType === 'manager'
    || (dimensionType === 'period' && !periodRowsAreManagers);
  const bucketKey = (row: { dimensionId: string; dimensionName: string }) =>
    rowsAreProductGroups ? row.dimensionName : row.dimensionId;

  const dealsByRow = useMemo(() => {
    const m = new Map<string, Deal[]>();
    for (const d of deals) {
      let key: string;
      if (dimensionType === 'period') key = periodRowsAreManagers ? d.manager_id : d.product_group_display;
      else if (dimensionType === 'manager') key = d.product_group_display;     // строки = товарные группы
      else if (dimensionType === 'product-group') key = d.manager_id;          // строки = менеджеры
      else if (dim === 'manager') key = d.manager_id;
      else if (dim === 'branch') key = mgrBranches[d.manager_id] ?? UNDEFINED_LABEL; // филиал = по менеджеру сделки
      // «Отдел» — по менеджеру сделки (id отдела, как dimensionId строк bySources);
      // «Товарная группа» — головная группа сделки (bySources считает так же, «по наибольшей»).
      else if (dim === 'department') key = d.team_id ?? '__no_team__';
      else if (dim === 'product_group') key = d.head_group_name ?? NO_PRODUCT_GROUP_LABEL;
      else if (dim === 'source') key = d.source_id ?? '__null__';
      else if (dimC === 'project') key = sourceProject(d.source_id, srcMap.get(d.source_id ?? '')?.name);
      else if (!d.source_id) key = NO_SOURCE_LABEL;
      else if (isCustomDimension(dimC)) key = customAssign?.[d.source_id] ?? UNASSIGNED_LABEL;
      else {
        const info = srcMap.get(d.source_id);
        key = info && !isCustomDimension(dim) ? (info[dim as keyof typeof info] as string | null ?? UNDEFINED_LABEL) : UNDEFINED_LABEL;
      }
      if (!m.has(key)) m.set(key, []);
      m.get(key)!.push(d);
    }
    return m;
  }, [deals, dimensionType, periodRowsAreManagers, dim, dimC, srcMap, mgrBranches, customAssign]);

  // Счётчик сделок строки — в подзаголовок измерения
  const rows = useMemo(() => rawRows.map(r => {
    const n = (dealsByRow.get(bucketKey(r)) ?? []).length;
    return { ...r, dimensionSubtitle: [r.dimensionSubtitle, `${n} сд.`].filter(Boolean).join(' · ') };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [rawRows, dealsByRow, dimensionType]);

  function toggle(id: string) {
    setExpanded(prev => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id); else n.add(id);
      return n;
    });
  }

  // Клик по цифре мини-отчёта: сделки пары «цель × строка», отфильтрованные по метрике.
  // Для маркетингового дрилл-дауна вторая сущность фильтруема только когда это менеджер.
  const canCellDrill = dimensionType !== 'source' || dim === 'manager';
  function handleCellClick(dimensionId: string, dimensionName: string, metricId: string) {
    // Секция группировки (отдел/филиал, задача #2390) — синтетический dimensionId
    // (__team__.../__branch__...), не соответствует ни одной реальной строке; клик по
    // её метрике не должен уходить в суб-дрилл с мусорным managerId/productGroup.
    // '__total__' сюда НЕ попадает (см. isTotal ниже) — это легитимный клик по строке
    // «Итого» (уже существовавшее поведение, независимое от #2390).
    if (dimensionId.startsWith('__team__') || dimensionId.startsWith('__branch__')) return;
    const m = metrics.find(x => x.id === metricId);
    const isTotal = dimensionId === '__total__';
    const base: SubDrill = {
      rowName: isTotal ? `${target.name} · Итого` : dimensionName,
      metricId,
      metricName: m?.nameRu,
    };
    if (dimensionType === 'period') {
      // Цель — бакет; сущностный фильтр даёт только строка мини-отчёта
      // (окно уже сужено до границ бакета в `period`).
      onCellDrill({ ...base, ...(isTotal ? {} : periodRowsAreManagers ? { managerId: dimensionId } : { productGroup: dimensionId }) });
    } else if (dimensionType === 'manager') {
      onCellDrill({ ...base, managerId: target.id, ...(isTotal ? {} : { productGroup: dimensionId }) });
    } else if (dimensionType === 'product-group') {
      onCellDrill({ ...base, productGroup: srcRow.value, ...(srcRow.teamId ? { teamId: srcRow.teamId } : {}), ...(isTotal ? {} : { managerId: dimensionId }) });
    } else {
      onCellDrill({ ...base, sourceDim: mainDim, sourceVal: srcRow.value, ...(srcRow.teamId ? { teamId: srcRow.teamId } : {}), ...(isTotal ? {} : { managerId: dimensionId }) });
    }
  }

  const label = dimensionType === 'period' ? (periodRowsAreManagers ? 'Менеджер' : 'Товарная группа')
    : dimensionType === 'manager' ? 'Товарная группа'
    : dimensionType === 'product-group' ? 'Менеджер'
    : dimLabelOf(dim);

  // Группировка секций (задача #2390) — только когда строки реально менеджеры
  // (rowsAreManagers, см. выше); иначе селектор скрыт, rows идут как есть.
  const effectiveGrouping: Grouping = rowsAreManagers ? miniGrouping : 'none';
  const groupedRows: MiniGroupRow[] = effectiveGrouping !== 'none' ? applyMiniGrouping(rows, effectiveGrouping, metrics) : rows;

  // «Поставить задачу» из строки мини-отчёта: строка (менеджер / товарная группа / прочее) + цель дрилла уровнем выше.
  // Менеджер есть в строке или в цели → задача менеджеру (нужно assign); иначе — РОПу / по товару (нужно rop).
  const rowKind: RowTaskRow['kind'] = rowsAreManagers ? 'manager' : rowsAreProductGroups ? 'product-group' : 'other';
  const parentKind: RowTaskRow['kind'] = dimensionType === 'manager' ? 'manager' : dimensionType === 'product-group' ? 'product-group' : 'other';
  const rowTaskOn = !!onRowTask && !!rowTaskCaps
    && ((rowTaskCaps.manager && (rowKind === 'manager' || parentKind === 'manager')) || rowTaskCaps.rop);
  function handleRowTask(dimensionId: string, dimensionName: string) {
    if (!onRowTask) return;
    const flat = groupedRows.flatMap(r => [r, ...((r.children ?? []) as MiniGroupRow[])]);
    const row = flat.find(r => r.dimensionId === dimensionId);
    const ymdOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const teamId = dimensionId.startsWith('__team__') ? dimensionId.slice('__team__'.length) : null;
    onRowTask({
      row: { kind: rowKind, id: dimensionId, name: dimensionName },
      // «группа@@отдел» → id группы (тема задачи); отдел уже в target.name («Группа · Отдел»).
      parent: { kind: parentKind, id: parentKind === 'product-group' ? srcRow.value : target.id, name: target.name },
      teamManagerIds: teamId === null ? undefined
        : rawRows.filter(r => (r.teamId ?? '__no_team__') === teamId && !r.dimensionId.startsWith('__')).map(r => r.dimensionId),
      productGroupMode,
      period: { from: ymdOf(period.from), to: ymdOf(period.to) },
      figures: row ? metrics.slice(0, 12).map(m => ({ label: m.nameRu, value: formatValue(row.deltas[m.id]?.current ?? null, m.dataType, m.decimalPlaces) })) : [],
      scopeNote: departmentIds?.length ? 'выбранные отделы' : null,
    });
  }

  return (
    <div className="h-full flex flex-col">
      {rowsAreManagers && (
        <div className="px-3 sm:px-6 py-1.5 border-b border-[var(--color-border)] bg-[var(--color-bg-surface)] shrink-0 flex items-center justify-end">
          <GroupingSelector grouping={miniGrouping} onGroupingChange={setMiniGrouping} />
        </div>
      )}
      <div className="flex-1 min-h-0">
        <ReportTable
          rows={groupedRows}
          totals={totals}
          metrics={metrics}
          comparisonDisplay={props.comparisonDisplay ?? 'current'}
          metricDisplayModes={props.metricDisplayModes}
          comparisonThreshold={props.comparisonThreshold}
          isLoading={isLoading}
          grouping={effectiveGrouping}
          dimensionLabel={label}
          highlights={props.highlights}
          metricDecimalOverrides={props.metricDecimalOverrides}
          metricBorders={props.metricBorders}
          metricThresholdOverrides={props.metricThresholdOverrides}
          accentedMetricIds={props.accentedMetricIds}
          barMetricIds={props.barMetricIds}
          heatmapMetricIds={props.heatmapMetricIds}
          heatmapInvertedIds={props.heatmapInvertedIds}
          colorizeMetrics={props.colorizeMetrics}
          zebra={props.zebra}
          borderMode={props.borderMode}
          numberAlign={props.numberAlign}
          pinnedMetricIds={props.pinnedMetricIds}
          columnGroups={props.columnGroups}
          density={props.density}
          tableScale={props.tableScale}
          sortBy={sort.key}
          sortDir={sort.dir}
          onSortChange={(by, dir) => onSortChange({ key: by, dir })}
          onRowClick={id => toggle(id)}
          onCellClick={canCellDrill ? handleCellClick : undefined}
          onCreateTask={rowTaskOn ? handleRowTask : undefined}
          expandedRowIds={expanded}
          renderExpandedRow={row => {
            const rowDeals = dealsByRow.get(bucketKey(row)) ?? [];
            return rowDeals.length
              ? <DealsTable deals={sortDealsBy(rowDeals, dealSort)} fields={dealCols} sortKey={dealSort?.key} sortDir={dealSort?.dir} onSort={onDealSort} onDealOpen={onDealOpen} tableScale={props.tableScale} />
              : <div className="px-6 py-3 text-xs text-[var(--color-text-muted)]">Нет сделок за период</div>;
          }}
        />
      </div>
    </div>
  );
}

export function DrilldownDrawer(props: Props) {
  const { target, dimensionType, grouped, onGroupedChange, toolbarExtras, drilldownDimension, onDrilldownDimensionChange, onClose, metricIds } = props;
  const { options: drillDimOptions, labelOf: dimLabelOf, canonicalOf } = useSourceDimensionOptions(true);
  // Карточка сделки (клик по строке в любом списке сделок)
  const [openDealId, setOpenDealId] = useState<number | null>(null);
  // Суб-дрилл из мини-отчёта (клик по цифре)
  const [sub, setSub] = useState<SubDrill | null>(null);
  // Сортировка мини-отчёта (2-й уровень) — задача #2388: живёт в DrilldownDrawer
  // (который не размонтируется при переходе на суб-дрилл/3-й уровень и обратно),
  // а не в MiniReport (который размонтируется, см. `sub ? <SubDealsView/> :
  // <MiniReport/>` ниже). Дефолт берётся из сортировки основного отчёта РОВНО
  // один раз — при монтировании drawer'а (новый target = новый drawer, см. key={...}
  // в SalesReportPage), так что первое открытие не меняет поведение.
  const [miniSort, setMiniSort] = useState<MiniReportSort>({ key: props.sortBy ?? null, dir: props.sortDir ?? 'desc' });

  // ── Собственные фильтры дрилл-дауна (п. Н4 спеки) ──────────────────────────
  // При открытии дрилл-даун наследует период/фильтры основного отчёта (значения
  // props на момент монтирования — новый target всегда монтирует новый компонент,
  // см. key={...} в SalesReportPage). Дальше пользователь может их менять здесь;
  // это состояние ЛОКАЛЬНО и не пробрасывается обратно в основной отчёт.
  const [localPeriod, setLocalPeriod] = useState<DateRange>(() => props.period);
  const [localComparison, setLocalComparison] = useState<DateRange>(() => props.comparison ?? recomputeComparison(props.period));
  const [localDepartmentIds, setLocalDepartmentIds] = useState<string[]>(() => props.departmentIds ?? []);
  const [localDealScope, setLocalDealScope] = useState<DealScope>(() => props.dealScope);
  const [localClientType, setLocalClientType] = useState<ClientType>(() => props.clientType ?? 'all');
  const [localProductGroupMode, setLocalProductGroupMode] = useState<ProductGroupMode>(() => props.productGroupMode);
  const [localAccountType, setLocalAccountType] = useState<AccountType>(() => props.accountType ?? 'managers');

  // Смена любого локального фильтра сбрасывает открытый суб-дрилл (иначе он
  // остаётся отфильтрован под уже неактуальную комбинацию «строка × метрика»).
  function updateLocalPeriod(p: DateRange) { setSub(null); setLocalPeriod(p); }
  function updateLocalComparison(p: DateRange) { setSub(null); setLocalComparison(p); }
  function updateLocalDepartmentIds(ids: string[]) { setSub(null); setLocalDepartmentIds(ids); }
  function updateLocalDealScope(v: DealScope) { setSub(null); setLocalDealScope(v); }
  function updateLocalClientType(v: ClientType) { setSub(null); setLocalClientType(v); }
  function updateLocalProductGroupMode(v: ProductGroupMode) { setSub(null); setLocalProductGroupMode(v); }
  function updateLocalAccountType(v: AccountType) { setSub(null); setLocalAccountType(v); }

  const viewProps: Props = {
    ...props,
    onDealOpen: setOpenDealId,
    period: localPeriod,
    comparison: localComparison,
    departmentIds: localDepartmentIds,
    dealScope: localDealScope,
    clientType: localClientType,
    productGroupMode: localProductGroupMode,
    accountType: localAccountType,
  };
  // Групповые цели (отдел/филиал/итого) всегда открываются плоским списком сделок
  const isGroupTarget = !!target.kind;
  // Local grouping state: metric-click opens flat automatically; otherwise report setting.
  // В режиме пачек мини-отчёт недоступен: он считает свои строки обычным прогоном
  // отчёта по ПЕРИОДУ (см. queryFn ниже, /api/reports/run без batch), а разрезы
  // мини-отчёта (товарные группы, источники) пачек вообще не знают. Показываем
  // плоский список — ровно те сделки, из которых сложилась ячейка.
  const batchMode = !!props.batch;
  const [localGrouped, setLocalGrouped] = useState<boolean>(
    batchMode || target.metricId || isGroupTarget ? false : (grouped ?? true));
  // Follow external changes of the report setting (e.g. from «Вид» inside the drawer),
  // without overriding the initial metric-click auto-flat.
  const prevGrouped = useRef(grouped);
  useEffect(() => {
    if (prevGrouped.current !== grouped) {
      prevGrouped.current = grouped;
      setLocalGrouped(batchMode ? false : (grouped ?? true));
    }
  }, [grouped]);
  // «По товарам: детально» (задача 28.10) — третий вид поверх тех же сделок, что
  // и «Нет». Не сохраняется в отчёт (настройка отчёта — только Да/Нет), живёт,
  // пока открыт дрилл.
  const [productsView, setProductsView] = useState(false);
  function handleToggle(v: boolean) {
    setProductsView(false);
    setLocalGrouped(v);
    setSub(null);
    // Explicit toggle is a report setting (saved with the report); the automatic
    // metric-click "нет" above is transient and doesn't touch it.
    onGroupedChange?.(v);
  }
  const { closing, requestClose } = useSlideClose(onClose);
  useEscapeClose(requestClose); // Esc закрывает верхнюю панель (стек в хуке)
  return (
    <div className="fixed inset-0 z-50 flex">
      {/* Полоска-подложка для закрытия — только там, где есть место (sm+). Цвет/прозрачность
          — общий эталон затемнения (SLIDE_BACKDROP_BG, правка 09.07). */}
      <div
        className={`hidden sm:block w-[10%] shrink-0 ${SLIDE_BACKDROP_BG} cursor-pointer slide-backdrop-fade ${closing ? 'opacity-0' : 'opacity-100'}`}
        onClick={requestClose}
      />
      {/* Язычок-таб на границе подложки и панели — только там, где подложка вообще есть (sm+);
          на мобиле панель фуллскрин (подложки нет, некуда цеплять таб) — там остаётся обычный
          крестик в шапке (см. кнопку ниже, sm:hidden). */}
      <PanelCloseTab onClick={requestClose} style={{ left: '10%', transform: 'translateX(-100%)' }} />
      <div className={`flex-1 min-w-0 bg-[var(--color-bg)] flex flex-col shadow-2xl overflow-hidden ${closing ? 'slide-panel-out-right' : 'slide-panel-in-right'}`}>
        <div className="flex items-center justify-between flex-wrap gap-y-2 px-3 sm:px-6 py-3 sm:py-4 border-b border-[var(--color-border)] bg-[var(--color-bg-surface)] shrink-0">
          <div className="min-w-0 flex-1">
            <h2 className="font-semibold text-[var(--color-text)] text-base truncate">
              {target.name}
              {target.metricId && (
                <span className="ml-2 align-middle inline-block px-2 py-0.5 text-[11px] font-normal rounded-full bg-[color-mix(in_srgb,var(--color-accent)_12%,transparent)] text-[var(--color-accent)]">
                  {target.metricName ?? target.metricId}
                </span>
              )}
            </h2>
            <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
              {format(localPeriod.from, 'd MMM', { locale: ru })} — {format(localPeriod.to, 'd MMM yyyy', { locale: ru })}
              {productsView ? ' · по товарам: детально' : localGrouped && (dimensionType === 'manager' ? ' · по товарным группам'
                : dimensionType === 'source' ? ` · по: ${dimLabelOf(drilldownDimension ?? 'contact_type').toLowerCase()}`
                : ' · по менеджерам')}
              {!productsView && !localGrouped && ' · все сделки'}
            </p>
          </div>
          <div className="flex items-center flex-wrap gap-2 sm:gap-3 shrink-0 ml-auto pl-2">
            {toolbarExtras}
            {dimensionType === 'source' && onDrilldownDimensionChange && (
              <>
                <span className="text-xs text-[var(--color-text-muted)]">Разбивка</span>
                <SearchSelect
                  ariaLabel="Разбивка"
                  value={canonicalOf(drilldownDimension ?? 'contact_type')}
                  onChange={v => { setSub(null); onDrilldownDimensionChange(v as DrilldownDimension); }}
                  options={drillDimOptions.map(d => ({ value: d.key, label: d.label, hint: d.custom ? 'группировка' : null }))}
                  className="text-xs"
                />
              </>
            )}
            {/* Групповым целям «Да» недоступно (только плоский список), но разложить
                их сделки по товарам можно — поэтому переключатель есть всегда. */}
            <span className="text-xs text-[var(--color-text-muted)]">Группировка</span>
            <div className="flex border border-[var(--color-border)] rounded-lg overflow-hidden text-xs">
              {(isGroupTarget ? [false] as const : [true, false] as const).map(v => (
                <button
                  key={String(v)}
                  onClick={() => handleToggle(v)}
                  className={`px-2.5 py-1 transition-colors ${!productsView && (isGroupTarget ? !v : localGrouped === v) ?'bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`}
                >
                  {v ? 'Да' : 'Нет'}
                </button>
              ))}
              <button
                onClick={() => { setSub(null); setProductsView(true); }}
                title="Все уникальные товары из сделок выборки: сколько сделок, продаж, отгрузок и отказов с каждым"
                className={`px-2.5 py-1 whitespace-nowrap transition-colors ${productsView ? 'bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`}
              >
                По товарам: детально
              </button>
            </div>
            <button onClick={requestClose} className="sm:hidden p-2 hover:bg-[var(--color-bg-hover)] rounded-lg transition-colors"><X size={18} /></button>
          </div>
        </div>
        {/* Собственные фильтры дрилл-дауна: период + весь набор фильтров основного
            отчёта (отделы, тип сделок/клиента/аккаунтов, товарные группы). Наследуются
            при открытии, дальше независимы от основного отчёта (см. localXxx выше). */}
        <div className="flex items-center gap-2 px-3 sm:px-6 py-2 border-b border-[var(--color-border)] bg-[var(--color-bg-surface)] shrink-0 flex-wrap">
          <PeriodRangeControls
            period={localPeriod}
            comparison={localComparison}
            onPeriodChange={updateLocalPeriod}
            onComparisonChange={updateLocalComparison}
          />
          {dimensionType !== 'source' && (
            <DepartmentPicker departmentIds={localDepartmentIds} onDepartmentIdsChange={updateLocalDepartmentIds} withManagers />
          )}
          <FiltersMenu
            dealScope={localDealScope}
            onDealScopeChange={updateLocalDealScope}
            clientType={localClientType}
            onClientTypeChange={updateLocalClientType}
            productGroupMode={localProductGroupMode}
            onProductGroupModeChange={updateLocalProductGroupMode}
            showProductGroupPicker
            accountType={dimensionType === 'manager' ? localAccountType : undefined}
            onAccountTypeChange={dimensionType === 'manager' ? updateLocalAccountType : undefined}
          />
        </div>
        <div className="flex-1 overflow-hidden">
          {/* Клиент — всегда плоский список его сделок: мини-отчёт «клиент ×
              вторая сущность» здесь не строится (задача 10.08, v1).
              Клиентские метрики (раздел «Повторные»: LTV-окна, новые/повторные,
              когорты) — свой вид «заказчики со свёрнутыми сделками» (задача 17.08):
              он идёт ПЕРВЫМ, потому что для этих метрик и мини-отчёт, и плоский
              список врут — у метрик нет date_field каталога, фильтр по ним не
              применялся и показывались все сделки периода. */}
          {/* Клиентский дрилл ловит: (а) клик по ЛЮБОЙ метрике клиентской семьи —
              включая медианы/доли, у которых нет точного населения (сервер
              подставит «все отгрузки клиентов»); (б) клик по строке БЕЗ метрики в
              отчёте, где все выбранные метрики клиентские (витрина «Повторные») —
              раньше такие клики уводили в мини-отчёт по группам/менеджерам,
              бесполезный для клиентских чисел (баг-репорт владельца 17.08). */}
          {productsView
            ? <ProductDetailView
                query={flatDealQuery(viewProps)}
                renderDeals={q => <DealsListBody query={q} dealFields={viewProps.dealFields} onDealOpen={setOpenDealId} tableScale={viewProps.tableScale} />}
              />
            : dimensionType !== 'client'
            // Строка «группа × отдел»: клиентский движок отдела не знает — показал бы клиентов всей группы.
            && !(dimensionType === 'product-group' && target.id.includes('@@'))
            && (
              (target.metricId && CLIENT_FAMILY_METRIC_IDS.includes(target.metricId))
              || (!target.metricId && metricIds.length > 0 && metricIds.every(id => CLIENT_FAMILY_METRIC_IDS.includes(id)))
            )
            ? <ClientDealsView {...viewProps} grouped={localGrouped} />
            : localGrouped && !isGroupTarget && dimensionType !== 'client'
            ? (sub
                ? <SubDealsView {...viewProps} sub={sub} onBack={() => setSub(null)} />
                : <MiniReport {...viewProps} onCellDrill={setSub} sort={miniSort} onSortChange={setMiniSort} />)
            : <FlatDealsView {...viewProps} />}
        </div>
      </div>
      {openDealId !== null && <DealCard dealId={openDealId} onClose={() => setOpenDealId(null)} />}
    </div>
  );
}

// ── Дрилл-даун по ЯВНОМУ списку сделок (вне отчётов: «Висяки по РОПам», 01.12) ──
// Та же оболочка, что у DrilldownDrawer (полоса-подложка 10% на sm+, на мобиле — весь экран, язычок закрытия, Esc,
// шапка с названием и бейджем метрики, карточка сделки по клику), а тело — плоский список сделок (DealsListBody,
// как «Группировка: Нет» в отчётах) по id из fetchOverride. Период/фильтры/мини-отчёт отчёта здесь неприменимы:
// населённость ячейки уже посчитана экраном. Отчёты этот компонент не используют — их поведение не меняется.
/** Подсветка строк списка сделок: id + подсказка на строке. */
export interface DealMark { ids: Set<number>; title: string }

export function ExplicitDealsDrawer({ name, metricName, subtitle, fetchKey, fetchDeals, dealFields, onClose, emptyLabel, mark, managerUnderName }: {
  name: string;
  mark?: DealMark;
  metricName?: string;
  subtitle?: string;
  fetchKey: unknown[];
  fetchDeals: () => Promise<{ deals: Deal[]; total_count: number; total_amount: number }>;
  dealFields?: string[];
  onClose: () => void;
  emptyLabel?: string;
  /** Менеджер сделки второй строкой под названием (см. DealsTable). */
  managerUnderName?: boolean;
}) {
  const [openDealId, setOpenDealId] = useState<number | null>(null);
  const { closing, requestClose } = useSlideClose(onClose);
  useEscapeClose(requestClose);
  return (
    <div className="fixed inset-0 z-50 flex">
      <div
        className={`hidden sm:block w-[10%] shrink-0 ${SLIDE_BACKDROP_BG} cursor-pointer slide-backdrop-fade ${closing ? 'opacity-0' : 'opacity-100'}`}
        onClick={requestClose}
      />
      <PanelCloseTab onClick={requestClose} style={{ left: '10%', transform: 'translateX(-100%)' }} />
      <div className={`flex-1 min-w-0 bg-[var(--color-bg)] flex flex-col shadow-2xl overflow-hidden ${closing ? 'slide-panel-out-right' : 'slide-panel-in-right'}`}>
        <div className="flex items-center justify-between gap-2 px-3 sm:px-6 py-3 sm:py-4 border-b border-[var(--color-border)] bg-[var(--color-bg-surface)] shrink-0">
          <div className="min-w-0 flex-1">
            <h2 className="font-semibold text-[var(--color-text)] text-base truncate">
              {name}
              {metricName && (
                <span className="ml-2 align-middle inline-block px-2 py-0.5 text-[11px] font-normal rounded-full bg-[color-mix(in_srgb,var(--color-accent)_12%,transparent)] text-[var(--color-accent)]">
                  {metricName}
                </span>
              )}
            </h2>
            {subtitle && <p className="text-xs text-[var(--color-text-muted)] mt-0.5 truncate">{subtitle}</p>}
          </div>
          <button type="button" onClick={requestClose} aria-label="Закрыть" className="tap-target sm:hidden p-2 hover:bg-[var(--color-bg-hover)] rounded-lg transition-colors"><X size={18} /></button>
        </div>
        <div className="flex-1 overflow-hidden">
          <DealsListBody fetchOverride={{ key: fetchKey, fn: fetchDeals }} dealFields={dealFields} onDealOpen={setOpenDealId} emptyLabel={emptyLabel} mark={mark} managerUnderName={managerUnderName} />
        </div>
      </div>
      {openDealId !== null && <DealCard dealId={openDealId} onClose={() => setOpenDealId(null)} />}
    </div>
  );
}

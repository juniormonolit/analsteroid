'use client';
import { useEscapeClose } from '@/lib/hooks/useEscapeClose';
import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import { DealFilterButton, DealFilterChips } from './DealFilterButton';
import type { DealFilter } from '@/lib/metrics/dealFilters';
import { useUrlState, useUrlStateBatch, dateRangeParam, enumParam, stringParam, type UrlDateRange, listParam } from '@/lib/hooks/useUrlState';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Trash2, Info, Filter } from 'lucide-react';
import { hasPerm } from '@/lib/auth/perms';
import type { SessionUser } from '@/lib/auth/session';
import { defaultPeriod, defaultComparison } from '@/lib/period';
import { useAccountDepartments } from '@/lib/hooks/useAccountDepartments';
import { FilterBar, countAllDepartmentIds, GROUPING_LABELS } from './FilterBar';
import { ReportToolbar } from './ReportToolbar';
import { MobileReportBar } from './MobileReportBar';
import { ReportTable } from './ReportTable';
import { MetricPanel, getHighlightDockLeft } from './MetricPanel';
import { ViewSettings, loadViewPrefs, saveViewPrefs, DEFAULT_VIEW_PREFS, type ViewPrefs } from './ViewSettings';
import { HighlightEditor } from './HighlightEditor';
import { SaveReportModal } from './SaveReportModal';
import { SourceAttrChips } from './SourceAttrPicker';
import { ATTR_FILTER_SLUGS, attrToDealFilters, splitDealFilters, type AttrSelection } from '@/lib/marketing/sourceFilter';
import { DrilldownDrawer } from './DrilldownDrawer';
import { ClientCardDrawer } from '@/features/client-module/ui/ClientCardDrawer';
import { MetricChartModal, type MetricChartTarget } from './MetricChartModal';
import type { DrilldownTarget } from './DrilldownDrawer';
import { ComparisonPanel } from './ComparisonPanel';
import { aggregateGroupDeltas, type Deltas } from '@/features/reports/lib/aggregateDeltas';
import type { DealScope, ClientType, Grouping, Metric, ProductGroupMode, ComparisonDisplay, BorderMode, CreatedTimeFilter, FirstTouchFilter } from '@/lib/metrics/types';
import type { DateRange, CalendarUnit } from '@/lib/period';
import type { PeriodsDimension, CompareMode } from '@/features/reports/engine/byPeriods';
import { PeriodReportControls } from './PeriodReportControls';
import { BatchModeControl, type BatchModeState } from './BatchModeControl';
import { bucketRange, comparisonBucketOf } from '@/features/reports/lib/periodBuckets';
import type { MetricHighlightConfig, SavedReport, SavedReportInput } from '@/lib/saved-reports/types';
import { resolveRelativePeriod, resolveComparison } from '@/lib/saved-reports/period';
import type { MetricFilters, MetricConditionFilter } from '@/lib/reports/metricFilter';
import { searchRows } from '@/features/reports/lib/groupExpansion';
import { ATTR_GROUPING, isAttrGrouping, splitAttrRowId } from '@/lib/marketing/sourceAttrs';
import { groupingRepeatsEntity, parseSourceDimension, splitSourceRowId, type SourceDimension, type DrilldownDimension } from '@/lib/marketing/dimensions';
import { useSourceDimensionOptions } from '@/features/marketing/lib/useMarketingCatalog';
import { ReportError } from '@/features/reports/ui/ReportError';
import { reportResponseError } from '@/lib/reports/reportError';
import { queryMetricIds } from '@/lib/reports/queryMetricIds';
import { useIsMobile } from '@/lib/hooks/useMediaQuery';
import { branchLabel } from '@/lib/org/branchLabel';
import { isHeatmapEnabled, isRelativeDataType, toggleHeatmap } from '@/lib/metrics/heatmapDefault';
import { useTableScale } from '@/lib/hooks/useTableScale';
import { buildExportTable, tableToTsv, type ExportSourceRow, type ExportTotals } from '@/features/reports/lib/tableExport';
import { buildExportFilename } from '@/features/reports/lib/exportFilename';
import { exportTableToExcel } from '@/features/reports/lib/exportExcel';
import { exportNodeToPng } from '@/features/reports/lib/exportImage';
import { exportNodeToPdf } from '@/features/reports/lib/exportPdf';
import { UserGroupsBar, CreateGroupButton, GroupSelectPanel, type UserReportGroup } from './UserGroupsBar';
import { ReportTabsBar } from './ReportTabsBar';
import { MetricBreakdownProvider, MetricBreakdownContext, type BreakdownReportContext } from './MetricBreakdownContext';
import { loadTabsStore, saveTabsStore, newTabId, type ReportTab, type ReportTabSnapshot, type ReportTabsStore } from '@/features/reports/lib/reportTabs';
import { diffFromPreset } from '@/features/reports/lib/presetDiff';
import { RESPONSE_SLUG, RESPONSE_CATEGORIES_SLUG, RESPONSE_SLUGS, spPickKey } from '@/lib/realizations/responseMetrics';
import { SupplyTasksDrill } from '@/features/realizations/ui/SupplyTasksDrill';
import { LogistCallsDrill } from '@/features/realizations/ui/LogistCallsDrill';
import { isCallMetric } from '@/lib/realizations/callMetrics';
import { CreateTaskDrawer } from '@/features/tasker/ui/create/CreateTaskDrawer';
import { fetchRopTaskOptions, ROP_OPTIONS_KEY, type RopProductContext } from '@/features/tasker/ui/create/RopTaskForm';
import { planRowTask, type RowTaskCaps, type RowTaskInput, type RowTaskRow } from '@/features/reports/rowTask';
import { useReadOnly } from '@/lib/hooks/useReadOnly';
import type { SearchSelectOption } from '@/components/ui/SearchSelect';

/** Дата → YYYY-MM-DD по локальному календарю (границы периода отчёта — локальные полночи). */
const ymdLocal = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
import { formatValue } from '@/lib/format';
import { REALIZATION_SLUGS, REGIONS_SLUG, LOGIST_DRILL_STATUS, LOGIST_METRICS, needsCallUpgrade, upgradeLogistView } from '@/lib/realizations/logistMetrics';


type MergedRow = {
  dimensionId: string;
  dimensionName: string;
  dimensionSubtitle?: string;
  responsibleName?: string | null;
  teamId: string | null;
  teamName: string | null;
  branchName?: string | null;
  /** Только в периоде сравнения (сейчас сделок нет) — см. features/reports/engine/compOnlyRows.ts. */
  compOnly?: boolean;
  deltas: Deltas;
  // Пользовательская группа (задача 2653): у синтетической строки — число
  // участников (для честного «N чел.» в подытогах при группировке).
  ugroupSize?: number;
};

type GroupedMergedRow = MergedRow & { isGroup?: boolean; children?: MergedRow[]; };

// Честная агрегация группы — features/reports/lib/aggregateDeltas.ts (общая с «Итого»
// по отфильтрованным строкам в ReportTable).

// Синтетическая строка «Без группы» (правка Серёги 31.07 №1): id-константа —
// дискриминатор в обработчиках кликов и в ReportTable (свёрнута по умолчанию).
export const NOGROUP_ROW_ID = '__ugroup__nogroup__';

// Пользовательские группы (задача 2653): участники схлопываются в строку-агрегат
// с ТОЙ ЖЕ агрегацией, что у строк отдела/филиала (aggregateGroupDeltas —
// суммы + пересчёт calculated по формуле, сравнение периодов включено).
// Строка группы — isGroup с children: участники «исчезают из общего списка» и
// живут внутри группы (раскрываются шевроном).
// withNoGroup (правка Серёги 31.07 №1): все НЕ вошедшие ни в одну группу строки
// схлопываются в одну агрегатную «Без группы» (тот же движок aggregateGroupDeltas,
// children = участники). Решение по сочетанию с группировкой: «Без группы»
// работает ТОЛЬКО в режиме «Без группировки» (grouping='none') — при группировке
// по отделу/филиалу/итого поведение прежнее (свободные строки остаются в своих
// отделах; «Без группы» поверх отделов дублировала бы их подытоги, а внутри
// каждого отдела теряла бы смысл «всё остальное»). Сброс всех групп возвращает
// обычный вид (groups.length===0 → rows как есть).
function applyUserGroups(rows: MergedRow[], groups: UserReportGroup[], metrics: Metric[], withNoGroup = false): GroupedMergedRow[] {
  if (groups.length === 0) return rows;
  const memberOf = new Map<string, string>();
  for (const g of groups) for (const m of g.member_ids) memberOf.set(m, g.id);
  const byGroup = new Map<string, MergedRow[]>();
  const rest: MergedRow[] = [];
  for (const r of rows) {
    const gid = memberOf.get(r.dimensionId);
    if (gid) {
      const arr = byGroup.get(gid) ?? [];
      arr.push(r);
      byGroup.set(gid, arr);
    } else rest.push(r);
  }
  const groupRows: GroupedMergedRow[] = [];
  for (const g of groups) {
    const members = byGroup.get(g.id) ?? [];
    if (members.length === 0) continue; // участники не в текущем срезе — группу не рисуем
    // Общий отдел/филиал участников (этап 2 — работа при группировке): если все
    // из одного отдела, строка группы живёт ВНУТРИ него; иначе поднимается на
    // верхний уровень (см. displayRows). Аналогично для филиала.
    const commonTeam = members.every(m => m.teamId === members[0].teamId) ? members[0].teamId : null;
    const commonBranch = members.every(m => (m.branchName ?? 'СПб') === (members[0].branchName ?? 'СПб')) ? (members[0].branchName ?? 'СПб') : null;
    groupRows.push({
      dimensionId: `__ugroup__${g.id}`,
      dimensionName: `${g.name} (${members.length})`,
      teamId: commonTeam, teamName: commonTeam ? members[0].teamName : null,
      branchName: commonBranch,
      ugroupSize: members.length,
      deltas: aggregateGroupDeltas(members, metrics),
      isGroup: true, children: members,
    });
  }
  // Авто-«Без группы»: рисуем, только если хоть одна группа реально видна в срезе
  // (иначе схлопнули бы ВЕСЬ отчёт в одну строку без пользы) и есть кого собирать.
  // Инвариант сверки: Σ(группы) + «Без группы» = Итого отчёта — участники не
  // теряются и не двоятся (каждая строка попадает ровно в один из двух наборов).
  if (withNoGroup && groupRows.length > 0 && rest.length > 0) {
    return [...groupRows, {
      dimensionId: NOGROUP_ROW_ID,
      dimensionName: `Без группы (${rest.length})`,
      teamId: null, teamName: null, branchName: null,
      ugroupSize: rest.length,
      deltas: aggregateGroupDeltas(rest, metrics),
      isGroup: true, children: rest,
    }];
  }
  return [...groupRows, ...rest];
}

function applyClientGrouping(rows: MergedRow[], grouping: Grouping, metrics: Metric[], headcountLabel: string | null = 'чел.'): GroupedMergedRow[] {
  if (grouping === 'none') return rows;

  if (grouping === 'total') {
    return [{
      dimensionId: '__total__', dimensionName: 'Итого', teamId: null, teamName: null,
      deltas: aggregateGroupDeltas(rows, metrics), isGroup: true, children: rows,
    }];
  }

  if (grouping === 'branch') {
    // Костыль сравнения отделов по городам: город (филиал) → АГРЕГИРОВАННЫЕ строки
    // отделов (не менеджеры). Всё, что не Москва и не Краснодар, — СПб (правило
    // заказчика; в byManagers оно же — фолбэк для менеджеров без филиала).
    const order: string[] = [];
    const groups = new Map<string, MergedRow[]>();
    for (const row of rows) {
      const key = row.branchName ?? 'СПб';
      if (!groups.has(key)) { groups.set(key, []); order.push(key); }
      groups.get(key)!.push(row);
    }

    return order.map(branch => {
      const members = groups.get(branch)!;
      const teamOrder: string[] = [];
      const byTeam = new Map<string, MergedRow[]>();
      for (const row of members) {
        const tk = row.teamId ?? '__no_team__';
        if (!byTeam.has(tk)) { byTeam.set(tk, []); teamOrder.push(tk); }
        byTeam.get(tk)!.push(row);
      }
      const teamRows: MergedRow[] = teamOrder.map(tk => {
        const tm = byTeam.get(tk)!;
        // Пользовательская группа целиком из этого филиала (задача 2653, этап 2):
        // отдаём её собственную строку (isGroup с участниками), а не безликий
        // подытог — дрилл-даун/раскрытие группы сохраняются и внутри филиала.
        if (tm.length === 1 && tm[0].dimensionId.startsWith('__ugroup__')) {
          return { ...tm[0], dimensionSubtitle: `${tm[0].ugroupSize ?? 1} уч.` };
        }
        const teamName = tm[0]?.teamName ?? 'Без отдела';
        const headcount = tm.reduce((sum, r) => sum + (r.ugroupSize ?? 1), 0);
        return {
          dimensionId: `__team__${tk}`,
          dimensionName: teamName,
          ...(headcountLabel ? { dimensionSubtitle: `${headcount} ${headcountLabel}` } : {}),
          teamId: tk,
          teamName,
          branchName: branch,
          deltas: aggregateGroupDeltas(tm, metrics),
        };
      });
      // Ручные группы — в конец списка отделов филиала (18.08): раньше строка
      // группы вставала по позиции первого участника, посреди отделов.
      teamRows.sort((a, b) =>
        Number(a.dimensionId.startsWith('__ugroup__')) - Number(b.dimensionId.startsWith('__ugroup__')));
      return {
        dimensionId: `__branch__${branch}`,
        // Display-слой (п.5 правок 09.07/2): «СПб»→«Санкт-Петербург» и т.п. — ключ
        // dimensionId/branchName остаётся сырым (маршрутизация дрилл-дауна/фильтры).
        dimensionName: branchLabel(branch),
        teamId: null,
        teamName: null,
        branchName: branch,
        deltas: aggregateGroupDeltas(members, metrics),
        isGroup: true,
        children: teamRows,
      };
    });
  }

  // grouping === 'team'
  const order: string[] = [];
  const groups = new Map<string, MergedRow[]>();
  for (const row of rows) {
    const key = row.teamId ?? '__no_team__';
    if (!groups.has(key)) { groups.set(key, []); order.push(key); }
    groups.get(key)!.push(row);
  }

  return order.map(key => {
    const members = groups.get(key)!;
    const name = members[0]?.teamName ?? 'Без отдела';
    // Ручные группы внутри отдела (правка владельца 18.08): раньше строка группы
    // вставала ПОСРЕДИ менеджеров отдела — на месте своего первого участника по
    // исходному порядку строк, — а остальные менеджеры оставались россыпью, и
    // «Итого» по ручной разбивке не читалось. Теперь при наличии хотя бы одной
    // ручной группы в отделе свободные менеджеры схлопываются в «Без группы»
    // с тем же агрегатом. Инвариант: Σ(ручные группы) + «Без группы» = подытог
    // отдела — каждый менеджер ровно в одном наборе. Порядок «группы сверху,
    // „Без группы“ последней» — тот же, что в режиме «Без группировки».
    const ugroups = members.filter(m => m.dimensionId.startsWith('__ugroup__'));
    let children: MergedRow[] = members;
    if (ugroups.length > 0) {
      const loose = members.filter(m => !m.dimensionId.startsWith('__ugroup__'));
      children = [
        ...ugroups,
        ...(loose.length > 0 ? [{
          // id уникален В ПРЕДЕЛАХ отдела — по нему же дрилл находит свободных
          // менеджеров именно этого отдела (см. handleCellClick).
          dimensionId: `${NOGROUP_ROW_ID}:${key}`,
          dimensionName: `Без группы (${loose.length})`,
          teamId: key, teamName: name,
          branchName: members[0]?.branchName ?? null,
          ugroupSize: loose.length,
          deltas: aggregateGroupDeltas(loose, metrics),
          isGroup: true, children: loose,
        } as MergedRow] : []),
      ];
    }
    return {
      dimensionId: `__team__${key}`,
      dimensionName: name,
      teamId: key,
      teamName: name,
      deltas: aggregateGroupDeltas(members, metrics),
      isGroup: true,
      children,
    };
  });
}

interface Props {
  reportSlug: string;
  title: string;
  preset?: SavedReport | null;
  // «Создать отчёт» (задача 1572): страница открыта как /sales/{slug}?new=1 —
  // пустой отчёт выбранной сущности в режиме редактирования. Влияет на:
  // (1) стартовый набор метрик — пустой, а не DEFAULT_METRIC_IDS;
  // (2) подсказку «Добавьте метрики», пока метрик нет.
  // (было: (3) точечное разрешение «Сохранить» в Лайте только для этого флоу —
  // с задачи 2990 «Сохранить» показывается всегда вне зависимости от basic, см.
  // ReportToolbar.tsx; forceShowSave/isNew ниже оставлен как безвредный no-op.)
  isNew?: boolean;
  /** Стартовый набор колонок вместо DEFAULT_METRIC_IDS (отчёты с собственным
   *  набором метрик, напр. «Ответы на запросы», задача #8034). */
  defaultMetricIds?: string[];
  /** Группы колонок по умолчанию (отчёты «Реализации», задача #8126). */
  defaultColumnGroups?: { name: string; metricIds: string[] }[];
  /** Градиент по умолчанию: включить у метрик и «меньше = лучше» (#8126). */
  defaultHeatmapMetricIds?: string[];
  defaultHeatmapInvertedIds?: string[];
}

const DEFAULT_METRIC_IDS = [
  'primary_deals_count',
  'primary_reservations_count',
  'primary_confirmed_count',
  'primary_sales_count',
  'primary_shipments_count',
  'primary_reservations_amount',
  'primary_confirmed_amount',
  'primary_sales_amount',
  'primary_shipments_amount',
];

export function SalesReportPage({ reportSlug, title, preset, isNew = false, defaultMetricIds, defaultColumnGroups, defaultHeatmapMetricIds, defaultHeatmapInvertedIds }: Props) {
  const startMetricIds = defaultMetricIds ?? DEFAULT_METRIC_IDS;
  const isMobile = useIsMobile();
  const router = useRouter();
  const qc = useQueryClient();

  // Задача 2824: приоритет источников состояния — URL (если параметр явно
  // присутствует в адресе) ПОБЕЖДАЕТ и пресет сохранённого отчёта, и restore
  // вкладки из localStorage. Иначе открытие диплинка вида
  // `/sales/saved/<id>?dealScope=primary` тут же затиралось бы обратно
  // значением из сохранённого отчёта на первом же useEffect ниже — весь смысл
  // «пришли ссылку с настройками» терялся бы молча. urlHasRef — снимок ДО
  // применения preset/tab-restore эффектов на монтировании; сами эти эффекты
  // держат стабильный deps-массив (см. их eslint-disable рядом), поэтому
  // читаем актуальные searchParams через ref, а не добавляем их в зависимости.
  const searchParams = useSearchParams();
  const urlHasRef = useRef(searchParams);
  urlHasRef.current = searchParams;
  const urlHas = useCallback((key: string) => urlHasRef.current.has(key), []);
  // Реальный сохранённый отчёт из БД (userLogin непустой — см. isSavedPreset) —
  // для restore вкладки (инцидент 19.10), читается через ref по той же причине.
  const presetRef = useRef<SavedReport | null>(null);
  presetRef.current = preset?.userLogin ? preset : null;

  // Пункт 3а спеки: тумблер «Обычная/Про» из ЛК. Пока грузится/не резолвится — не
  // урезаем UI (fail-open к «Про»), чтобы не мигать тулбаром на первом рендере.
  const { data: uiModeData } = useQuery<{ uiMode: 'basic' | 'pro' }>({
    queryKey: ['ui-mode'],
    queryFn: async () => {
      const res = await fetch('/api/me/ui-mode');
      if (!res.ok) throw new Error('failed');
      return res.json();
    },
    staleTime: 60_000,
  });
  const isPro = uiModeData ? uiModeData.uiMode !== 'basic' : true;

  // Переименование/удаление отчёта из заголовка (задача 1605, финальное решение
  // владельца 10.07/3): раньше карандаш+корзинка стояли в строке сайдбара — три
  // раунда правок владелец забраковал каждый вариант компоновки там и решил
  // убрать их из сайдбара насовсем, перенеся в заголовок ОТКРЫТОГО отчёта
  // (по hover на title, «туда просто так мышкой никто не лазит»). Права те же,
  // что были в AppShell.tsx: свой личный отчёт правит владелец, витринный —
  // admin (action.shared_reports.manage) — то же правило, что canDeleteShared/
  // ownReports там же. currentUser грузится тем же эндпоинтом, что и в
  // SaveReportModal.tsx (единственный источник сессии на клиенте).
  const { data: currentUser } = useQuery<SessionUser | null>({
    queryKey: ['auth-session'],
    queryFn: async () => {
      const res = await fetch('/api/auth/session');
      if (!res.ok) return null;
      const data = await res.json();
      return data.user ?? null;
    },
    staleTime: 60_000,
  });
  const canManageReport = !!preset && !!currentUser && (
    preset.isShared ? hasPerm(currentUser, 'action.shared_reports.manage') : preset.userLogin === currentUser.login
  );
  const [renamingTitle, setRenamingTitle] = useState(false);
  const [titleValue, setTitleValue] = useState(title);
  useEffect(() => { setTitleValue(title); }, [title]);

  async function commitTitleRename() {
    setRenamingTitle(false);
    const trimmed = titleValue.trim();
    if (!preset || !trimmed || trimmed === preset.name) { setTitleValue(title); return; }
    const res = await fetch(`/api/saved-reports/${preset.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: trimmed }),
    });
    if (res.ok) {
      qc.invalidateQueries({ queryKey: ['saved-reports'] });
      router.refresh();
    } else {
      const data = await res.json().catch(() => ({}));
      alert(data.error ?? 'Не удалось переименовать отчёт');
      setTitleValue(title);
    }
  }

  async function handleDeleteReport() {
    if (!preset) return;
    // Требование владельца (та же формулировка, что раньше была в сайдбаре):
    // подтверждение обязательно — кнопки рядом, промахнуться легко. Удаление
    // мягкое (уходит в корзину, откуда можно восстановить) — уточняем в тексте.
    if (!confirm(`Удалить отчёт «${preset.name}»? Он переместится в корзину — оттуда можно восстановить.`)) return;
    await fetch(`/api/saved-reports/${preset.id}`, { method: 'DELETE' });
    qc.invalidateQueries({ queryKey: ['saved-reports'] });
    qc.invalidateQueries({ queryKey: ['saved-reports-trash'] });
    router.push('/home');
  }
  // ── Задача 2824 (план из аудита адресуемости, п.1.1) ────────────────────────
  // Поля отчёта, которые реально определяют «какой это отчёт» — период,
  // сравнение, срез сделок/клиентов, группировка, набор метрик, поиск,
  // сортировка, доп.фильтры — переведены на useUrlState: это то, что
  // ФАКТИЧЕСКИ уходит в /api/reports/run (см. queryKey/queryFn ниже) и то,
  // ради чего пересылают ссылку на отчёт. Формат-настройки отображения (зебра,
  // границы, цвет метрик, точность, дрилл-даун-детали и т.п.) остаются
  // локальным useState — это персональные предпочтения ПРОСМОТРА, а не
  // «какой отчёт открыт» (та же граница, что и так уже проведена для viewPrefs
  // в localStorage, см. ниже). Контракт хука и разбор границы — WORKLOG,
  // задача 2824, и `ai_docs/fresh_docs/DESIGN_GUIDELINES.md`.
  //
  // default вычисляется ОДИН раз на монтирование (не на каждый рендер) — иначе
  // «текущий момент» внутри defaultPeriod()/defaultComparison() гулял бы между
  // рендерами и путал сравнение «равно дефолту → не пишем в URL» (см. коммент
  // в lib/hooks/useUrlState.ts::dateRangeParam).
  const initialPeriod = useMemo<UrlDateRange>(defaultPeriod, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Дефолт НОВОГО отчёта (без сохранённого пресета) — предыдущий период ТОЙ ЖЕ
  // длины, вплотную к началу основного (задача 1666: регрессия f9d69d4 подставляла
  // сюда календарный «весь предыдущий месяц» — это семантика ЯВНОГО клика по
  // быстрой кнопке-пресету, см. calendarComparisonForPreset в lib/period, а не
  // дефолта конструктора). См. lib/period::defaultComparison.
  const initialComparison = useMemo<UrlDateRange>(defaultComparison, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [period, setPeriod]             = useUrlState<DateRange>('period', dateRangeParam(initialPeriod));
  const [comparison, setComparison]     = useUrlState<DateRange>('cmp', dateRangeParam(initialComparison));
  const [dealScope, setDealScope]       = useUrlState<DealScope>('dealScope', enumParam(['primary', 'repeat', 'all'], 'all'));
  const [clientType, setClientType]     = useUrlState<ClientType>('clientType', enumParam(['all', 'b2c', 'b2b'], 'all'));
  const [grouping, setGrouping]         = useUrlState<Grouping>('grouping', enumParam(['none', 'team', 'branch', 'total', 'src_project', 'src_channel', 'src_kind'], 'none'));
  // Отчёт «По периодам» (задача владельца 09.08): шаг группировки, разрез дрилла и
  // база сравнения. Все три определяют «какой это отчёт» — значит в URL, как период
  // и срез (та же граница, что описана выше). В остальных отчётах не используются.
  const [periodUnit, setPeriodUnit]           = useUrlState<CalendarUnit>('unit', enumParam(['day', 'week', 'month', 'quarter', 'year'], 'month'));
  const [periodDimension, setPeriodDimension] = useUrlState<PeriodsDimension>('dim', enumParam(['managers', 'product-groups'], 'managers'));
  const [compareMode, setCompareMode]         = useUrlState<CompareMode>('cmpMode', enumParam(['prev', 'yoy', 'none'], 'prev'));
  // «Создать отчёт» (задача 1572): новый отчёт стартует БЕЗ метрик (пустая
  // колонка сущности + подсказка ниже) — preset (если он всё же передан,
  // например прямой заход на /sales/saved/[id]) всегда выигрывает у isNew
  // через useEffect ниже, так что порядок приоритета верный.
  //
  // ВАЖНО (задача 2881, откат находки инцидента #2870): metricIds сознательно
  // НЕ на useUrlState, в отличие от соседних полей ниже. Волна 1 (#2824) сперва
  // перевела набор метрик на URL как источник правды — со стороны выглядело
  // симметрично остальным полям, но здесь другая семантика: удаление
  // метрики-колонки крестиком (штатное, всегда было чисто визуальным и
  // сбрасывалось на F5) начало писаться в URL через router.replace. При
  // следующем восстановлении вкладки/F5 `urlHas('metrics')` был true, и полный
  // пресет сохранённого отчёта из БД переставал применяться — второй источник
  // того же класса проблемы, что и снапшот вкладки в localStorage (см.
  // reportTabs.ts), только теперь ещё и в URL. Разбор — WORKLOG 03.08 (#2870),
  // `owners-inbox/analsteroid-incident-2870-wave1-rollback.html`. Период/срез/
  // группировка/сортировка на URL остаются — там «URL побеждает при первом
  // монтировании» корректная семантика (диплинк), у набора метрик — нет.
  const [metricIds, setMetricIds]       = useState<string[]>(isNew ? [] : startMetricIds);
  const [fetchedMetricIds, setFetchedMetricIds] = useState<string[]>(isNew ? [] : startMetricIds);
  // Выбор отделов — настройка АККАУНТА, не отчёта (задача Иосифа 15.07, миграция 102):
  // одно значение на пользователя для всех отчётов; из конфигов сохранённых отчётов
  // departmentIds больше не применяется (см. пропуск в useEffect preset ниже).
  const { departmentIds, ready: departmentsReady, setDepartmentIds } = useAccountDepartments();
  const [comparisonDisplay, setComparisonDisplay] = useUrlState<ComparisonDisplay>('cmpDisplay', enumParam(['full', 'partial', 'compact', 'current'], 'current'));
  const [metricDisplayModes, setMetricDisplayModes] = useState<Record<string, ComparisonDisplay>>({});
  const [comparisonThreshold, setComparisonThreshold] = useState<number>(5);
  // Дефолт группировки по товарам для НОВОГО отчёта — «Категория КЦ» (kc), правка
  // владельца (Серёга, 13.07): во всех отчётах товары по умолчанию считаются по
  // системе «Категория КЦ», а не «По наибольшему» (by_max).
  const [productGroupMode, setProductGroupMode]   = useUrlState<ProductGroupMode>('productGroupMode', enumParam(['kc', 'by_max'], preset?.productGroupMode ?? 'kc')); // дефолт пресета — без второго расчёта при открытии (#14617)
  const [highlights, setHighlights]     = useState<Record<string, MetricHighlightConfig>>({});
  const [search, setSearch]             = useUrlState<string>('q', stringParam(''));
  const [drilldown, setDrilldown]       = useState<DrilldownTarget | null>(null);
  const [tasksDrill, setTasksDrill]     = useState<{ filter: Record<string, string>; metric: string; name: string; metricName?: string } | null>(null);
  // Группа «Звонки» сводки логистов (#8314): scope — query-строка строки отчёта для /api/realizations/calls.
  const [callsDrill, setCallsDrill]     = useState<{ scope: string; name: string; metricId: string; metricName?: string } | null>(null);
  // Открытый дрилл и график — в URL (задача #8126, правило «у каждого состояния свой
  // URL»): ?drill=<id строки>&drillMetric=<metricId>, ?chart=<id строки>&chartMetric=.
  // URL — источник правды: клик пишет адрес, эффект ниже открывает панель по адресу
  // (так же открывается прямой заход по ссылке и «назад» в браузере закрывает её).
  const nullableParam = { parse: (raw: string) => raw || null, serialize: (v: string | null) => v, default: null as string | null, mode: 'push' as const };
  const [drillParam] = useUrlState<string | null>('drill', nullableParam);
  const [drillMetricParam] = useUrlState<string | null>('drillMetric', nullableParam);
  // «По клиентам»: клик по имени клиента открывает единую карточку клиента (#11255), адрес — ?client=<contact_id>.
  const [clientCardParam] = useUrlState<string | null>('client', nullableParam);
  const [chartParam] = useUrlState<string | null>('chart', nullableParam);
  const [chartMetricParam] = useUrlState<string | null>('chartMetric', nullableParam);
  const patchUrl = useUrlStateBatch('push');
  // «График из отчёта» (фича Серёги 01.08): цель открытого графика метрики.
  const [chartTarget, setChartTarget]   = useState<MetricChartTarget | null>(null);
  // Режим «Сравнение» (п. Н2 спеки): выбор сущностей живёт в состоянии страницы (не в
  // БД) — так он переживает закрытие/повторное открытие слайдера в рамках сессии.
  const [showComparison, setShowComparison] = useState(false);
  // Режим выборки «Последние N закрытых сделок» (ТЗ владельца 28.09). Только разрез
  // «по менеджерам»: «последние N сделок» — понятие менеджера, у товарной группы или
  // источника его нет. Сравнение с прошлым периодом в этом режиме выключается: прошлая
  // пачка — это не календарный период, мешать их в одной таблице нельзя.
  const [batchMode, setBatchMode] = useState<BatchModeState>({ on: false, size: 100, useZombies: false });
  const [compareIds, setCompareIds]     = useState<string[]>([]);
  const [showMetricPanel, setShowMetricPanel]       = useState(false);
  const [showSaveModal, setShowSaveModal]           = useState(false);
  const [configuringMetricId, setConfiguringMetricId] = useState<string | null>(null);
  const [pinnedMetricIds, setPinnedMetricIds] = useState<string[]>([]);
  const [metricDecimalOverrides, setMetricDecimalOverrides] = useState<Record<string, number>>({});
  // Вертикальные границы колонок (правка владельца 31.08): metricId → {l, r} в px.
  const [metricBorders, setMetricBorders] = useState<Record<string, { l?: number; r?: number }>>({});
  const [metricThresholdOverrides, setMetricThresholdOverrides] = useState<Record<string, number>>({});
  const [accentedMetricIds, setAccentedMetricIds] = useState<string[]>([]);
  const [barMetricIds, setBarMetricIds] = useState<string[]>([]);
  const [heatmapMetricIds, setHeatmapMetricIds] = useState<string[]>(defaultHeatmapMetricIds ?? []);
  const [heatmapInvertedIds, setHeatmapInvertedIds] = useState<string[]>(defaultHeatmapInvertedIds ?? []);
  const [colorizeMetrics, setColorizeMetrics] = useState(false);
  // «Зебра» (правка владельца 09.07): лёгкая полосатость чётных строк ReportTable,
  // по умолчанию выкл (текущее поведение, вариант C без зебры).
  const [zebra, setZebra] = useState(false);
  // «Границы» (п.4 правок 09.07, встреча вечер): дефолт — полная сетка (новое поведение,
  // до этой правки вертикальных границ между метриками не было вовсе).
  const [borderMode, setBorderMode] = useState<BorderMode>('grid');
  const [themeAccent, setThemeAccent] = useState<string | null>(null); // legacy, UI выпилен
  const [numberAlign, setNumberAlign] = useState<'left' | 'center' | 'right'>('center');
  const [accountType, setAccountType] = useUrlState<'managers' | 'logists' | 'all'>('accountType', enumParam(['managers', 'logists', 'all'], 'managers'));
  const [drilldownDuplicate, setDrilldownDuplicate] = useState(true);
  const [drilldownMetricIds, setDrilldownMetricIds] = useState<string[]>([]);
  const [dealFields, setDealFields] = useState<string[] | undefined>(undefined);
  const [drilldownGrouped, setDrilldownGrouped] = useState(true);
  // Встроенные разрезы справочника + группировки «Ещё → Источники» (`g:<id>`).
  const [sourceDimension, setSourceDimension] = useUrlState<SourceDimension>('sourceDim', {
    parse: (raw) => parseSourceDimension(raw) ?? 'brand',
    serialize: (v) => v,
    // Дефолт — разрез самого пресета (#14617): с 'brand' страница «По проектам», пока адрес не
    // дописан, успевала послать тяжёлый отчёт по брендам — дважды за одно открытие.
    default: (preset?.sourceDimension as SourceDimension | undefined) ?? 'brand',
  });
  const { labelOf: sourceDimLabelOf } = useSourceDimensionOptions();
  const [drilldownDimension, setDrilldownDimension] = useState<DrilldownDimension>('contact_type');
  const [sortBy, setSortBy] = useUrlState<string | null>('sortBy', {
    parse: (raw) => raw,
    serialize: (v) => v,
    default: null,
  });
  const [sortDir, setSortDir] = useUrlState<'asc' | 'desc'>('sortDir', enumParam(['asc', 'desc'], 'desc'));
  // Фильтр по цвету/условию + сортировка по цвету (правка владельца 09.07, панель
  // настроек метрики → «Фильтр и сортировка»). Намеренно СЕССИОННОЕ состояние — не
  // персистится в SavedReport (меньше риска на первый заход), сбрасывается сменой отчёта.
  const [metricFilters, setMetricFilters] = useState<MetricFilters>({});
  // Задача 1569 (владелец, «побаловаться») — экспериментальные фильтры сегментации
  // по нерабочему времени («Создана» / «Первая обработка», см. FiltersMenu.tsx +
  // lib/metrics/offHoursFilters.ts). Тем же паттерном, что metricFilters выше:
  // намеренно СЕССИОННОЕ состояние, НЕ персистится в SavedReport — добавление
  // персистентности потребовало бы миграции БД (saved_reports — типизированная
  // таблица без catch-all JSON-колонки, см. отчёт задачи), что вне разрешённых
  // правок этой задачи; сбрасывается сменой отчёта, как metricFilters.
  // Задача 2824: в URL всё же вынесены (это тоже «фильтры», см. план п.1.1) —
  // сессионность касалась только SavedReport-персистентности, не адресуемости.
  const [createdTimeFilter, setCreatedTimeFilter] = useUrlState<CreatedTimeFilter>('createdTime', enumParam(
    ['all', 'business_hours', 'weekday_after_hours', 'weekend'], 'all',
  ));
  const [firstTouchFilter, setFirstTouchFilter] = useUrlState<FirstTouchFilter>('firstTouch', enumParam(
    ['all', 'off_hours', 'business_hours'], 'all',
  ));
  // «Фильтр сделок» (задача владельца 07.08): условия, режущие набор сделок ВСЕГО
  // отчёта. В отличие от createdTimeFilter выше, персистится и в URL, и в
  // сохранённом отчёте (решение владельца: «сохранять и в ссылке, и в отчёте» —
  // чтобы можно было сделать постоянный «Отчёт по крупным сделкам» и скинуть его
  // РОПу ссылкой). JSON в query-параметре: условий немного, а собственный
  // компактный формат пришлось бы парсить в двух местах.
  const [dealFilters, setDealFilters] = useUrlState<DealFilter[]>('dealFilters', {
    parse: (raw) => {
      if (!raw) return [];
      try {
        const v = JSON.parse(raw);
        return Array.isArray(v) ? v as DealFilter[] : [];
      } catch { return []; }
    },
    serialize: (v) => (v.length ? JSON.stringify(v) : null),
    default: [],
  });
  // Фильтр «Проекты» (14090): в URL — устойчивые значения, в запросах — условия src_* того же
  // «Фильтра сделок»: так он действует на строки, итоги, сравнение, график и проваливание.
  const [attrProject, setAttrProject] = useUrlState<string[]>('project', listParam());
  const [attrChannel, setAttrChannel] = useUrlState<string[]>('ptype', listParam());
  const [attrKind, setAttrKind]       = useUrlState<string[]>('pkind', listParam());
  const attrOn = ATTR_FILTER_SLUGS.has(reportSlug);
  const attrKey = JSON.stringify([attrProject, attrChannel, attrKind]);
  const attrFilter = useMemo<AttrSelection>(
    () => ({ project: attrProject, channel: attrChannel, kind: attrKind }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [attrKey],
  );
  const setAttrFilter = useCallback((v: AttrSelection) => {
    setAttrProject(v.project); setAttrChannel(v.channel); setAttrKind(v.kind);
  }, [setAttrProject, setAttrChannel, setAttrKind]);
  const attrDealFilters = useMemo(() => (attrOn ? attrToDealFilters(attrFilter) : []), [attrOn, attrFilter]);
  const reportDealFilters = useMemo(
    () => (attrDealFilters.length ? [...dealFilters, ...attrDealFilters] : dealFilters),
    [dealFilters, attrDealFilters],
  );
  const [columnGroups, setColumnGroups] = useState<{ name: string; metricIds: string[] }[]>(defaultColumnGroups ?? []);
  const [viewPrefs, setViewPrefs] = useState<ViewPrefs>(DEFAULT_VIEW_PREFS);

  useEffect(() => { setViewPrefs(loadViewPrefs()); }, []);
  function updateViewPrefs(p: ViewPrefs) { setViewPrefs(p); saveViewPrefs(p); }

  // «Масштаб таблиц» ЛК (бриф 09.07, п.3): глобальный per-user множитель, применяется
  // ко всем таблицам отчёта (основная/дрилл-даун/сделки) — НЕ per-report настройка,
  // источник — users.table_scale (см. ViewSettings.tsx — «Размер шрифта» убран оттуда).
  const { tableScaleMult } = useTableScale();

  // #8314: вид «Сводки по логистам», сохранённый до группы «Звонки» (только lg_-колонки),
  // дополняется звонками после применения — функциональные апдейты идут после setX(...)
  // пресета/снапшота в той же пачке. Флаг ставит applyPreset/applyTabSnapshot.
  const callUpgradePending = useRef(false);
  const applyCallUpgrade = () => {
    if (!callUpgradePending.current) return;
    callUpgradePending.current = false;
    const up = (f: (v: ReturnType<typeof upgradeLogistView>) => string[], key: 'metricIds' | 'heatmapOn' | 'heatmapInverted') =>
      (list: string[]) => f(upgradeLogistView({ metricIds: [], columnGroups: [], heatmapOn: [], heatmapInverted: [], [key]: list }));
    setMetricIds(up(v => v.metricIds, 'metricIds'));
    setFetchedMetricIds(up(v => v.metricIds, 'metricIds'));
    setHeatmapMetricIds(up(v => v.heatmapOn, 'heatmapOn'));
    setHeatmapInvertedIds(up(v => v.heatmapInverted, 'heatmapInverted'));
    setColumnGroups(g => upgradeLogistView({ metricIds: [], columnGroups: g, heatmapOn: [], heatmapInverted: [] }).columnGroups);
  };

  // Инцидент 19.10 («Товары - Менеджеры»: у директора 21 товарная группа, у
  // супер-админа 64 при одинаковом ответе сервера). Всё, что определяет ДАННЫЕ
  // сохранённого отчёта — какие сделки, за какой период, в каком разрезе, какие
  // строки отфильтрованы, — вынесено сюда отдельно от формата. Эта часть
  // применяется не только на монтировании пресета, но и ПОВЕРХ восстановленной
  // вкладки (restore ниже): старая вкладка в localStorage больше не может молча
  // подсунуть забытый поиск/фильтр по метрике/другой период в общий отчёт.
  // Из вкладки переживают только набор метрик, сортировка и оформление.
  // Сессионные фильтры (поиск, по метрикам, по нерабочему времени) в отчёте не
  // хранятся — «как сохранено» = пусто. URL-диплинк (respectUrl) по-прежнему
  // побеждает: присланная ссылка с ?period=/?q= — осознанный срез.
  const applyPresetData = useCallback((p: SavedReport, opts?: { respectUrl?: boolean }) => {
    const keep = (key: string) => !!opts?.respectUrl && urlHasRef.current.has(key);
    if (p.periodMode === 'relative' && p.relativePeriod) {
      const per = resolveRelativePeriod(p.relativePeriod);
      const c = resolveComparison(per, p.comparisonMode, p.relativePeriod);
      if (!keep('period')) setPeriod(per);
      if (!keep('cmp')) setComparison(c);
    } else if (p.fixedPeriod) {
      if (!keep('period')) setPeriod({ from: new Date(p.fixedPeriod.from), to: new Date(p.fixedPeriod.to) });
      if (p.fixedComparison && !keep('cmp')) {
        setComparison({ from: new Date(p.fixedComparison.from), to: new Date(p.fixedComparison.to) });
      }
    }
    if (!keep('dealScope')) setDealScope(p.dealScope);
    if (!keep('clientType')) setClientType(p.clientType);
    if (!keep('grouping')) setGrouping(p.grouping);
    if (!keep('productGroupMode')) setProductGroupMode(p.productGroupMode);
    if (!keep('accountType')) setAccountType(p.accountType ?? 'managers');
    if (!keep('sourceDim')) setSourceDimension((p.sourceDimension as SourceDimension) ?? 'brand');
    // «По периодам» (миграция 170): у отчётов остальных типов колонки пустые —
    // дефолты те же, что у нового отчёта.
    if (!keep('unit')) setPeriodUnit((p.periodUnit as CalendarUnit) ?? 'month');
    if (!keep('dim')) setPeriodDimension(p.periodDimension ?? 'managers');
    if (!keep('cmpMode')) setCompareMode(p.compareMode ?? 'prev');
    // Фильтр сделок хранится в отчёте — раньше не применялся вовсе (а
    // /sales/saved/[id] даже не выбирал deal_filters из БД).
    const saved = splitDealFilters(p.dealFilters);
    if (!keep('dealFilters')) setDealFilters(saved.rest);
    if (!keep('project')) setAttrProject(saved.attr.project);
    if (!keep('ptype')) setAttrChannel(saved.attr.channel);
    if (!keep('pkind')) setAttrKind(saved.attr.kind);
    if (!keep('q')) setSearch('');
    if (!keep('createdTime')) setCreatedTimeFilter('all');
    if (!keep('firstTouch')) setFirstTouchFilter('all');
    setMetricFilters({});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Задача 2824 + 2881: применение пресета сохранённого отчёта к состоянию экрана
  // целиком — данные (applyPresetData выше) + набор метрик и формат. Нужно из
  // ДВУХ мест: (1) на монтировании/смене пресета — с приоритетом явного
  // query-параметра диплинка (opts.respectUrl), (2) из кнопки «Вернуть исходный
  // вид» плашки расхождения — целиком, БЕЗ оглядки на URL (осознанное действие
  // пользователя). metricIds — БЕЗ keep()-гейта вовсе: набор метрик не живёт в URL.
  const applyPreset = useCallback((p: SavedReport, opts?: { respectUrl?: boolean }) => {
    const keep = (key: string) => !!opts?.respectUrl && urlHasRef.current.has(key);
    applyPresetData(p, opts);
    if (!keep('cmpDisplay')) setComparisonDisplay(p.comparisonDisplay);
    setMetricDisplayModes(p.metricDisplayModes ?? {});
    setComparisonThreshold(p.comparisonThreshold ?? 5);
    // p.departmentIds сознательно НЕ применяется: выбор отделов — настройка
    // аккаунта (useAccountDepartments), сохранённый отчёт её не перетирает.
    const ids = p.metricIds.length ? p.metricIds : ['all_core'];
    setMetricIds(ids);
    setFetchedMetricIds(ids);
    setHighlights(p.metricHighlights ?? {});
    setPinnedMetricIds(p.pinnedMetricIds ?? []);
    setMetricDecimalOverrides(p.metricDecimalOverrides ?? {});
    setMetricBorders(p.metricBorders ?? {});
    setMetricThresholdOverrides(p.metricThresholdOverrides ?? {});
    setAccentedMetricIds(p.accentedMetricIds ?? []);
    setBarMetricIds(p.barMetricIds ?? []);
    setHeatmapMetricIds(p.heatmapMetricIds ?? defaultHeatmapMetricIds ?? []);
    setHeatmapInvertedIds(p.heatmapInvertedIds ?? defaultHeatmapInvertedIds ?? []);
    if (REALIZATION_SLUGS.includes(reportSlug) && needsCallUpgrade(p.metricIds)) callUpgradePending.current = true;
    setColorizeMetrics(p.colorizeMetrics ?? false);
    setZebra(p.zebra ?? false);
    setBorderMode(p.borderMode ?? 'grid');
    setThemeAccent(p.themeAccent ?? null);
    setNumberAlign(p.numberAlign ?? 'center');
    setDrilldownDuplicate(p.drilldownDuplicateMetrics ?? true);
    setDrilldownMetricIds(p.drilldownMetricIds ?? []);
    setDealFields(p.dealFields ?? undefined);
    setDrilldownGrouped(p.drilldownGrouped ?? true);
    setDrilldownDimension((p.drilldownDimension as DrilldownDimension) ?? 'contact_type');
    if (!keep('sortBy')) setSortBy(p.sortBy ?? null);
    if (!keep('sortDir')) setSortDir(p.sortDir ?? 'desc');
    setColumnGroups(p.columnGroups ?? defaultColumnGroups ?? []);
    applyCallUpgrade();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!preset) return;
    applyPreset(preset, { respectUrl: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset?.id]);

  // Плашка расхождения (задача 2881): показывается ТОЛЬКО для реального
  // сохранённого отчёта из БД — встроенные пресеты (/sales/by-managers и т.п.)
  // вообще не передают preset (сравнивать не с чем); синтетический пресет
  // /marketing/[preset] (см. app/(app)/marketing/[preset]/page.tsx) собирается
  // в коде на лету и не лежит в saved_reports — userLogin у него пустая строка
  // (маркер «не настоящий сохранённый отчёт», реальные строки БД всегда с
  // логином владельца), у такого пресета «вернуть исходный» не имеет смысла
  // «вернуть к сохранённому», это и так текущий дефолт страницы.
  const isSavedPreset = !!preset?.userLogin;
  const presetDiff = useMemo(() => {
    if (!isSavedPreset || !preset) return [];
    // Решение владельца 19.10: плашка — ТОЛЬКО про добавление/удаление метрик.
    // Сортировка/формат — личное дело смотрящего; данные (период, срез, фильтры)
    // и так приводятся к сохранённым при каждом открытии (applyPresetData).
    return diffFromPreset(preset, metricIds);
  }, [isSavedPreset, preset, metricIds]);

  function handleResetToPreset() {
    if (!preset) return;
    // Без opts — целиком, без оглядки на URL (осознанное действие пользователя).
    // Обновляет React-состояние; персист-эффект вкладки (ниже) сам подхватит
    // новый снапшот и перезапишет localStorage на следующем рендере — F5 после
    // этого клика покажет ИМЕННО исходный вид, а не откат к прежнему состоянию
    // вкладки (проверено ручным сценарием, см. WORKLOG).
    applyPreset(preset);
  }

  // ── Вкладки отчётов «как в браузере» (фича Серёги 01.08) ────────────────────
  // Вкладка = экземпляр отчёта со своим полным состоянием (reportTabs.ts),
  // хранение localStorage per-user — осознанно эфемерно (НЕ БД/избранное).
  // Рендерится только активная вкладка (страница монтирует один SalesReportPage),
  // неактивные — сериализованный JSON, живых запросов не держат. Правила:
  //  * прямой заход по URL (сайдбар/диплинк) активирует последнюю вкладку этого
  //    route или создаёт новую — «открытие по URL = активная вкладка»; ?new=1
  //    всегда создаёт свежую;
  //  * «+» — новая вкладка-КОПИЯ текущего отчёта (UX-решение: сохраняет контекст,
  //    дефолтный отчёт всегда доступен сайдбаром);
  //  * переключение снапшотит текущую вкладку синхронно ДО ухода;
  //  * restore стоит ПОСЛЕ preset-эффекта — состояние вкладки выигрывает
  //    (это и есть «настроил и вернулся»); у сохранённого отчёта из БД —
  //    только метрики/сортировка/формат, данные поверх приводятся к
  //    сохранённым (applyPresetData, инцидент 19.10);
  //  * навигация между route-ами НЕ ремоунтит SalesReportPage (React сохраняет
  //    инстанс одинакового типа) — поэтому сброс tabsRestoredRef по pathname.
  const pathname = usePathname();
  const [tabsStore, setTabsStore] = useState<ReportTabsStore | null>(null);
  const tabsLogin = currentUser === undefined ? undefined : (currentUser?.login ?? null);
  const tabsRestoredRef = useRef(false);

  const buildTabSnapshot = useCallback((): ReportTabSnapshot => ({
    period: { from: period.from.toISOString(), to: period.to.toISOString() },
    comparison: { from: comparison.from.toISOString(), to: comparison.to.toISOString() },
    dealScope, clientType, grouping, metricIds,
    comparisonDisplay,
    metricDisplayModes: metricDisplayModes as Record<string, string>,
    comparisonThreshold, productGroupMode,
    highlights: highlights as Record<string, unknown>,
    pinnedMetricIds, metricDecimalOverrides, metricBorders, metricThresholdOverrides,
    accentedMetricIds, barMetricIds, heatmapMetricIds, heatmapInvertedIds,
    colorizeMetrics, zebra, borderMode, numberAlign, accountType,
    drilldownDuplicate, drilldownMetricIds, dealFields, drilldownGrouped,
    sourceDimension, drilldownDimension, sortBy, sortDir, columnGroups,
    metricFilters: metricFilters as Record<string, unknown>,
    dealFilters: reportDealFilters,
    createdTimeFilter, firstTouchFilter, search,
    periodUnit, periodDimension, compareMode,
  }), [period, comparison, dealScope, clientType, grouping, metricIds, comparisonDisplay, metricDisplayModes, comparisonThreshold, productGroupMode, highlights, pinnedMetricIds, metricDecimalOverrides, metricBorders, metricThresholdOverrides, accentedMetricIds, barMetricIds, heatmapMetricIds, heatmapInvertedIds, colorizeMetrics, zebra, borderMode, numberAlign, accountType, drilldownDuplicate, drilldownMetricIds, dealFields, drilldownGrouped, sourceDimension, drilldownDimension, sortBy, sortDir, columnGroups, metricFilters, reportDealFilters, createdTimeFilter, firstTouchFilter, search, periodUnit, periodDimension, compareMode]);

  // Задача 2824: respectUrl=true — только для ПЕРВОГО restore на монтировании
  // (см. вызов ниже) — там URL-параметр диплинка должен победить сохранённую
  // вкладку. При явном действии пользователя (клик по другой открытой вкладке,
  // закрытие текущей — handleTabSelect/handleTabClose ниже) снапшот вкладки
  // применяется целиком БЕЗ оглядки на URL — это осознанная смена конфигурации,
  // и адрес закономерно обновится ПОД неё (URL — следствие, не помеха).
  const applyTabSnapshot = useCallback((s: ReportTabSnapshot, opts?: { respectUrl?: boolean }) => {
    const keep = (key: string) => !!opts?.respectUrl && urlHasRef.current.has(key);
    if (!keep('period')) setPeriod({ from: new Date(s.period.from), to: new Date(s.period.to) });
    if (!keep('cmp')) setComparison({ from: new Date(s.comparison.from), to: new Date(s.comparison.to) });
    if (!keep('dealScope')) setDealScope(s.dealScope as DealScope);
    if (!keep('clientType')) setClientType(s.clientType as ClientType);
    if (!keep('grouping')) setGrouping(s.grouping as Grouping);
    // metricIds — задача 2881: НЕ в URL (см. объявление состояния выше), keep()
    // сюда больше не относится — снапшот вкладки применяется безусловно, как и
    // остальные не-URL поля формата ниже.
    setMetricIds(s.metricIds ?? []);
    setFetchedMetricIds(s.metricIds ?? []);
    if (!keep('cmpDisplay')) setComparisonDisplay(s.comparisonDisplay as ComparisonDisplay);
    setMetricDisplayModes((s.metricDisplayModes ?? {}) as Record<string, ComparisonDisplay>);
    setComparisonThreshold(s.comparisonThreshold ?? 5);
    if (!keep('productGroupMode')) setProductGroupMode(s.productGroupMode as ProductGroupMode);
    setHighlights((s.highlights ?? {}) as Record<string, MetricHighlightConfig>);
    setPinnedMetricIds(s.pinnedMetricIds ?? []);
    setMetricDecimalOverrides(s.metricDecimalOverrides ?? {});
    setMetricBorders(s.metricBorders ?? {});
    setMetricThresholdOverrides(s.metricThresholdOverrides ?? {});
    setAccentedMetricIds(s.accentedMetricIds ?? []);
    setBarMetricIds(s.barMetricIds ?? []);
    setHeatmapMetricIds(s.heatmapMetricIds ?? defaultHeatmapMetricIds ?? []);
    setHeatmapInvertedIds(s.heatmapInvertedIds ?? defaultHeatmapInvertedIds ?? []);
    if (REALIZATION_SLUGS.includes(reportSlug) && needsCallUpgrade(s.metricIds)) callUpgradePending.current = true;
    setColorizeMetrics(s.colorizeMetrics ?? false);
    setZebra(s.zebra ?? false);
    setBorderMode((s.borderMode ?? 'grid') as BorderMode);
    setNumberAlign((s.numberAlign ?? 'center') as 'left' | 'center' | 'right');
    if (!keep('accountType')) setAccountType((s.accountType ?? 'managers') as 'managers' | 'logists' | 'all');
    setDrilldownDuplicate(s.drilldownDuplicate ?? true);
    setDrilldownMetricIds(s.drilldownMetricIds ?? []);
    setDealFields(s.dealFields ?? undefined);
    setDrilldownGrouped(s.drilldownGrouped ?? true);
    if (!keep('sourceDim')) setSourceDimension((s.sourceDimension ?? 'brand') as SourceDimension);
    setDrilldownDimension((s.drilldownDimension ?? 'contact_type') as DrilldownDimension);
    if (!keep('sortBy')) setSortBy(s.sortBy ?? null);
    if (!keep('sortDir')) setSortDir((s.sortDir ?? 'desc') as 'asc' | 'desc');
    setColumnGroups(s.columnGroups ?? defaultColumnGroups ?? []);
    applyCallUpgrade();
    setMetricFilters((s.metricFilters ?? {}) as MetricFilters);
    // «Фильтр сделок» — как и остальные настройки отчёта, применяется из пресета,
    // но keep() уважает уже стоящий в URL фильтр: ссылка с фильтром важнее
    // сохранённого в отчёте (человек прислал конкретный срез — показываем его).
    const tabFilters = splitDealFilters((s.dealFilters ?? []) as DealFilter[]);
    if (!keep('dealFilters')) setDealFilters(tabFilters.rest);
    if (!keep('project')) setAttrProject(tabFilters.attr.project);
    if (!keep('ptype')) setAttrChannel(tabFilters.attr.channel);
    if (!keep('pkind')) setAttrKind(tabFilters.attr.kind);
    if (!keep('createdTime')) setCreatedTimeFilter((s.createdTimeFilter ?? 'all') as CreatedTimeFilter);
    if (!keep('firstTouch')) setFirstTouchFilter((s.firstTouchFilter ?? 'all') as FirstTouchFilter);
    if (!keep('q')) setSearch(s.search ?? '');
    if (!keep('unit')) setPeriodUnit((s.periodUnit ?? 'month') as CalendarUnit);
    if (!keep('dim')) setPeriodDimension((s.periodDimension ?? 'managers') as PeriodsDimension);
    if (!keep('cmpMode')) setCompareMode((s.compareMode ?? 'prev') as CompareMode);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Смена route без ремоунта (см. шапку блока) — форсим повторный restore.
  useEffect(() => {
    tabsRestoredRef.current = false;
    setTabsStore(null);
  }, [pathname]);

  // Инициализация/restore после резолва сессии (ключ localStorage — per-login).
  useEffect(() => {
    if (tabsLogin === undefined || tabsRestoredRef.current) return;
    const store = loadTabsStore(tabsLogin);
    let active = store.tabs.find(t => t.id === store.activeId) ?? null;
    if (isNew || !active || active.route !== pathname) {
      const reusable = isNew ? null
        : (store.tabs.filter(t => t.route === pathname).sort((a, b) => b.lastUsedAt - a.lastUsedAt)[0] ?? null);
      if (reusable) {
        active = reusable;
      } else {
        active = { id: newTabId(), route: pathname, name: title, state: null, lastUsedAt: Date.now() };
        store.tabs.push(active);
      }
      store.activeId = active.id;
    }
    active.lastUsedAt = Date.now();
    // respectUrl: true — единственный вызов на самом первом restore при
    // монтировании: диплинк с явным ?dealScope=/?period=/... должен победить
    // то, что было сохранено в localStorage с прошлого визита (задача 2824).
    if (active.state) applyTabSnapshot(active.state, { respectUrl: true });
    // Инцидент 19.10: у сохранённого отчёта данные — всегда как сохранено
    // (см. applyPresetData), вкладка несёт только метрики/сортировку/формат.
    // Только здесь — на открытии по URL; переключение между уже открытыми
    // вкладками (handleTabSelect) осознанно возвращает вкладку целиком.
    if (active.state && presetRef.current) applyPresetData(presetRef.current, { respectUrl: true });
    saveTabsStore(tabsLogin, store);
    setTabsStore(store);
    tabsRestoredRef.current = true;
  }, [tabsLogin, pathname, isNew, title, applyTabSnapshot, applyPresetData]);

  // Персист состояния активной вкладки при каждом изменении (дёшево, <5КБ JSON).
  useEffect(() => {
    if (!tabsRestoredRef.current || !tabsStore || tabsLogin === undefined) return;
    const active = tabsStore.tabs.find(t => t.id === tabsStore.activeId);
    if (!active || active.route !== pathname) return;
    active.state = buildTabSnapshot();
    active.lastUsedAt = Date.now();
    saveTabsStore(tabsLogin, tabsStore);
  }, [buildTabSnapshot, tabsStore, tabsLogin, pathname]);

  function handleTabSelect(tab: ReportTab) {
    if (!tabsStore) return;
    const cur = tabsStore.tabs.find(t => t.id === tabsStore.activeId);
    // Снапшот ДО ухода — состояние отчёта И позиция скролла (задача 2947):
    // tableContainerRef в этот момент ещё указывает на DOM уходящей вкладки.
    if (cur && cur.route === pathname) {
      cur.state = buildTabSnapshot();
      cur.scrollTop = tableContainerRef.current?.scrollTop ?? cur.scrollTop;
    }
    tabsStore.activeId = tab.id;
    tab.lastUsedAt = Date.now();
    saveTabsStore(tabsLogin ?? null, tabsStore);
    if (tab.route !== pathname) {
      router.push(tab.route);
    } else {
      if (tab.state) applyTabSnapshot(tab.state);
      setTabsStore({ ...tabsStore });
    }
  }

  function handleTabAdd() {
    if (!tabsStore) return;
    const snap = buildTabSnapshot();
    const cur = tabsStore.tabs.find(t => t.id === tabsStore.activeId);
    if (cur && cur.route === pathname) {
      cur.state = snap;
      cur.scrollTop = tableContainerRef.current?.scrollTop ?? cur.scrollTop;
    }
    const tab: ReportTab = { id: newTabId(), route: pathname, name: title, state: snap, lastUsedAt: Date.now() };
    tabsStore.tabs.push(tab);
    tabsStore.activeId = tab.id;
    saveTabsStore(tabsLogin ?? null, tabsStore);
    setTabsStore({ ...tabsStore });
  }

  function handleTabClose(tab: ReportTab) {
    if (!tabsStore) return;
    const idx = tabsStore.tabs.findIndex(t => t.id === tab.id);
    if (idx === -1) return;
    const wasActive = tabsStore.activeId === tab.id;
    tabsStore.tabs.splice(idx, 1);
    if (wasActive) {
      const next = tabsStore.tabs[idx] ?? tabsStore.tabs[idx - 1] ?? null;
      if (next) {
        tabsStore.activeId = next.id;
        next.lastUsedAt = Date.now();
        saveTabsStore(tabsLogin ?? null, tabsStore);
        if (next.route !== pathname) { setTabsStore({ ...tabsStore }); router.push(next.route); return; }
        if (next.state) applyTabSnapshot(next.state);
      } else {
        // Последняя вкладка закрыта — остаёмся на текущем отчёте свежей вкладкой.
        const fresh: ReportTab = { id: newTabId(), route: pathname, name: title, state: buildTabSnapshot(), lastUsedAt: Date.now() };
        tabsStore.tabs.push(fresh);
        tabsStore.activeId = fresh.id;
        saveTabsStore(tabsLogin ?? null, tabsStore);
      }
    } else {
      saveTabsStore(tabsLogin ?? null, tabsStore);
    }
    setTabsStore({ ...tabsStore });
  }

  function handleTabReorder(ids: string[]) {
    if (!tabsStore) return;
    const byId = new Map(tabsStore.tabs.map(t => [t.id, t]));
    const tabs = ids.map(id => byId.get(id)).filter((t): t is ReportTab => !!t);
    if (tabs.length !== tabsStore.tabs.length) return;
    const next = { ...tabsStore, tabs };
    saveTabsStore(tabsLogin ?? null, next);
    setTabsStore(next);
  }

  function handleTabRename(tab: ReportTab, name: string) {
    if (!tabsStore) return;
    tab.name = name;
    saveTabsStore(tabsLogin ?? null, tabsStore);
    setTabsStore({ ...tabsStore });
  }

  // Сравнение при смене периода теперь считает PeriodRangeControls (FilterBar.tsx —
  // задача 10.07: быстрый пресет → календарный шаг назад, ручной диапазон → хвост
  // той же длины, как раньше), через onComparisonChange={setComparison} ниже.
  const handlePeriodChange = useCallback((p: DateRange) => {
    setPeriod(p);
    // Тронул период — значит хочет календарь: выходим из режима пачек (правка
    // владельца 28.09, иначе выбор дат молча ни на что не влияет).
    setBatchMode(prev => (prev.on ? { ...prev, on: false } : prev));
  }, []);

  const { data: catalogData } = useQuery({
    queryKey: ['metrics-catalog'],
    queryFn: async () => {
      const res = await fetch('/api/catalog/metrics');
      if (!res.ok) throw new Error('Failed to load metrics catalog');
      return res.json() as Promise<{ metrics: import('@/lib/metrics/types').Metric[] }>;
    },
    staleTime: 5 * 60 * 1000,
  });
  const catalogMetrics = catalogData?.metrics ?? [];
  // fetchedMetricIds only grows — removals don't trigger re-fetch, additions do
  const metricIdsForQuery = queryMetricIds({
    fetched: fetchedMetricIds,
    shown: metricIds,
    sortBy,
    filtered: Object.entries(metricFilters).filter(([, f]) => f?.colorZone || f?.condition || f?.sortByColor).map(([id]) => id),
    coreIds: new Set(catalogMetrics.filter(m => m.isCore && !m.isHiddenInUi && m.isActive).map(m => m.id)),
  });
  const sourceMode = reportSlug === 'by-sources';
  // «По периодам» (задача 09.08): строки — сами периоды. Свой роут (см. шапку
  // app/api/reports/by-periods/route.ts): у него другой контракт сравнения и
  // не нужна тяжёлая план/звонковая обвязка /api/reports/run.
  const periodMode = reportSlug === 'by-periods';
  // «По клиентам» (задача 10.08): строка = клиент. Группировки/группы/тип
  // аккаунта неприменимы; дрилл строки — плоский список сделок клиента.
  const clientMode = reportSlug === 'by-clients';
  const batchAvailable = reportSlug === 'by-managers';
  // Отчёты раздела «Реализация» (задача #8126): не сделочные — сделочные фильтры скрыты.
  const responseMode = RESPONSE_SLUGS.includes(reportSlug);
  const realizationMode = responseMode || REALIZATION_SLUGS.includes(reportSlug);
  const batchActive = batchAvailable && batchMode.on;
  const changeBatchMode = (v: BatchModeState) => {
    setBatchMode(v);
    // Колонки сравнения в режиме пачек пустые по построению — гасим их сразу,
    // чтобы человек не увидел «-100 %» там, где сравнивать просто не с чем.
    if (v.on) setShowComparison(false);
  };
  // Группировка маркетингового отчёта по отделам/филиалам — строки «значение × отдел» с сервера.
  // Группировка по самой сущности отчёта — плоские строки, без второго уровня (#14208).
  const flatGrouping = sourceMode && groupingRepeatsEntity(grouping, sourceDimension);
  const sourceSplit = sourceMode && !flatGrouping && (grouping === 'team' || grouping === 'branch');
  // То же у «Товарных групп» (баг 22.12: «при объединении схлопывается в Без отдела и в Санкт-Петербург»):
  // строки «группа × отдел менеджера», дальше обычная группировка (byProductGroups.ts, splitByTeam).
  const pgSplit = reportSlug === 'by-product-groups' && (grouping === 'team' || grouping === 'branch');
  // Вторая строка группировок (14087) — только отчёты по источникам: строки «значение × проект/тип/вид».
  const attrSplit = sourceMode && !flatGrouping && isAttrGrouping(grouping) ? ATTR_GROUPING[grouping] : null;
  const teamSplit = sourceSplit || pgSplit;
  // Секции по проекту/типу/виду таблица собирает и показывает так же, как «По отделу».
  const viewGrouping: Grouping = flatGrouping ? 'none' : !isAttrGrouping(grouping) ? grouping : attrSplit ? 'team' : 'none';
  const queryKey = ['report', reportSlug, batchActive ? batchMode : null, period, comparison, dealScope, clientType, metricIdsForQuery, departmentIds, productGroupMode, accountType, sourceMode ? sourceDimension : null, teamSplit, attrSplit, createdTimeFilter, firstTouchFilter, reportDealFilters,
    periodMode ? periodUnit : null, periodMode ? periodDimension : null, periodMode ? compareMode : null];

  // «Обновить» пробивает серверный кэш отчёта (/api/reports/run, задача 08.12): флаг
  // живёт до первого запроса после нажатия; обычные перезапросы кэш не трогают.
  const freshNextRef = useRef(false);
  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey,
    queryFn: async () => {
      const fresh = freshNextRef.current;
      freshNextRef.current = false;
      const res = await fetch(periodMode ? '/api/reports/by-periods' : '/api/reports/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reportSlug,
          period:           { from: period.from.toISOString(), to: period.to.toISOString() },
          comparisonPeriod: { from: comparison.from.toISOString(), to: comparison.to.toISOString() },
          metricIds: metricIdsForQuery, // ровно то, что в ключе запроса (#14617)
          dealScope,
          clientType,
          departmentIds: departmentIds.length ? departmentIds : undefined,
          productGroupMode,
          accountType,
          sourceDimension: sourceMode ? sourceDimension : undefined,
          ...(teamSplit ? { splitByTeam: true } : {}),
          ...(attrSplit ? { splitByAttr: attrSplit } : {}),
          // Строки «только в прошлом периоде» (баг 22.12): сумма отделов = «Итого» и в «Пред.».
          compOnlyRows: true,
          createdTimeFilter,
          firstTouchFilter,
          dealFilters: reportDealFilters.length ? reportDealFilters : undefined,
          ...(batchActive ? { batch: { size: batchMode.size, useZombies: batchMode.useZombies } } : {}),
          ...(periodMode ? { unit: periodUnit, dimension: periodDimension, compareMode } : {}),
          ...(fresh ? { fresh: true } : {}),
        }),
      });
      if (!res.ok) throw new Error(reportResponseError(res.status, await res.text()));
      return res.json();
    },
    staleTime: 2 * 60 * 1000, // 2 min — prevent silent refetch on window focus
    refetchOnWindowFocus: false,
    // Не стартуем, пока не загрузился аккаунтный выбор отделов — иначе первый запрос
    // ушёл бы без фильтра и отчёт мигал нефильтрованными данными.
    enabled: departmentsReady,
  });

  const { data: globalHighlights } = useQuery({
    queryKey: ['global-highlights'],
    queryFn: async () => {
      const res = await fetch('/api/user-highlights');
      if (!res.ok) return {};
      return res.json() as Promise<Record<string, MetricHighlightConfig>>;
    },
    staleTime: 60_000,
  });

  const effectiveHighlights = useMemo(() => ({
    ...(globalHighlights ?? {}),
    ...highlights,
  }), [globalHighlights, highlights]);

  function handleConfigureHighlightSave(config: MetricHighlightConfig | null, scope: 'report' | 'global') {
    if (!configuringMetricId) return;
    if (scope === 'global') {
      handleGlobalHighlight(configuringMetricId, config);
    }
    setHighlights(prev => {
      const next = { ...prev };
      if (config) next[configuringMetricId] = config;
      else delete next[configuringMetricId];
      return next;
    });
    setConfiguringMetricId(null);
  }

  // Немедленная (без «Сохранить», без закрытия панели) очистка report-scope порогового
  // конфига метрики — вызывается HighlightEditor при переключении радиокнопки подсветки
  // на «Выключена»/«Градиент», пока пользователь ещё может продолжать редактировать
  // остальные настройки метрики в той же панели. Убирает старую асимметрию: heatmap-флаг
  // гасится мгновенно (onHeatmapToggle), а пороги должны гаситься так же мгновенно, а не
  // только по клику «Сохранить».
  function handleThresholdsClear() {
    if (!configuringMetricId) return;
    setHighlights(prev => {
      if (!(configuringMetricId in prev)) return prev;
      const next = { ...prev };
      delete next[configuringMetricId];
      return next;
    });
  }

  async function handleGlobalHighlight(metricId: string, config: MetricHighlightConfig | null) {
    await fetch(`/api/user-highlights/${metricId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
    });
  }

  // Возвращает результат вызывающей модалке — раньше ошибка (403/409/500) молча
  // проглатывалась, модалка закрывалась как будто всё сохранилось (баг 09.07:
  // «не работает сохранение в Отчёты Стаса/Роп монитор» — сервер падал на конфликте
  // имён, а фронтенд об этом не узнавал). Теперь модалка сама решает, закрываться
  // ей или показать ошибку и остаться открытой.
  //
  // Три режима (правка владельца 10.07, диалог конфликта имён в SaveReportModal):
  // - 'create' — обычное сохранение (нет конфликта имени) — POST, как раньше.
  // - 'update' — «Перезаписать» из диалога конфликта ИЛИ тихое пересохранение уже
  //   открытого отчёта (currentReportId) без конфликта — PUT по id, id сохраняется.
  // - 'copy' — «Сохранить копию» из диалога — POST с forceCopy: сервер вставляет
  //   новую строку, при совпадении имени В ТОМ ЖЕ скоупе сам подбирает свободное имя.
  async function handleSaveReport(
    input: SavedReportInput,
    opts: { mode: 'create' | 'update' | 'copy'; targetId?: string }
  ): Promise<{ ok: boolean; error?: string; name?: string }> {
    try {
      const res = opts.mode === 'update'
        ? await fetch(`/api/saved-reports/${opts.targetId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(input),
          })
        : await fetch('/api/saved-reports', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(opts.mode === 'copy' ? { ...input, forceCopy: true } : input),
          });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        return { ok: false, error: data.error ?? 'Не удалось сохранить отчёт' };
      }
      const data = await res.json().catch(() => ({}));
      setShowSaveModal(false);
      // Списки сохранённых отчётов в меню («Продажи», «Маркетинг»).
      qc.invalidateQueries({ queryKey: ['saved-reports'] });
      return { ok: true, name: data.name };
    } catch {
      return { ok: false, error: 'Сетевая ошибка при сохранении' };
    }
  }

  // Full catalog for MetricPanel (all non-hidden metrics)
  // Подытоги групп (регион в сводке логистов): каталог /api/catalog/metrics метрики
  // «Реализации» не отдаёт, без их определений подытог складывал доли (300 %) и
  // суммировал несуммируемое. Для этих slug'ов добавляем определения из кода (#8314).
  const groupingMetrics = useMemo(
    () => (REALIZATION_SLUGS.includes(reportSlug) ? [...catalogMetrics, ...LOGIST_METRICS] : catalogMetrics),
    [catalogMetrics, reportSlug],
  );

  const availableMetrics = data?.metrics ?? [];

  const orderedMetrics = useMemo(() => {
    const baseIds = metricIds.includes('all_core')
      ? availableMetrics.map((m: { id: string }) => m.id)
      : metricIds;
    // Reorder by column groups: grouped metrics (in group order) first, then ungrouped — preserving relative order.
    let ids = baseIds;
    if (columnGroups.length > 0) {
      const grouped = new Set<string>();
      const out: string[] = [];
      for (const g of columnGroups) {
        for (const id of g.metricIds) {
          if (baseIds.includes(id) && !grouped.has(id)) { out.push(id); grouped.add(id); }
        }
      }
      for (const id of baseIds) if (!grouped.has(id)) out.push(id);
      ids = out;
    }
    const map = new Map(catalogMetrics.map((m: import('@/lib/metrics/types').Metric) => [m.id, m]));
    return ids
      .map((id: string) => map.get(id) ?? availableMetrics.find((m: { id: string }) => m.id === id))
      .filter(Boolean);
  }, [availableMetrics, catalogMetrics, metricIds, columnGroups]);

  const dimensionType = clientMode ? 'client' : periodMode ? 'period' : sourceMode ? 'source' : reportSlug === 'by-product-groups' ? 'product-group' : 'manager';

  // Пользовательские группы (задача 2653): per-user, per-шкала (для товарных
  // групп kc/by_max несовместимы — dimensionKey включает режим).
  const userGroupsKey = dimensionType === 'product-group' ? `product-group:${productGroupMode}` : 'manager';
  const { data: userGroupsData } = useQuery<{ groups: UserReportGroup[] }>({
    queryKey: ['report-groups', userGroupsKey],
    queryFn: async () => {
      const res = await fetch(`/api/report-groups?dimensionKey=${encodeURIComponent(userGroupsKey)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    // В «По периодам» строки — бакеты времени, объединять их в пользовательские
    // группы нечего (и незачем грузить справочник групп).
    enabled: !sourceMode && !periodMode && !clientMode,
    staleTime: 60 * 1000,
    refetchOnWindowFocus: false,
  });
  const userGroups = useMemo(() => userGroupsData?.groups ?? [], [userGroupsData]);
  // К отчёту применяются только ВКЛЮЧЁННЫЕ группы (тумблер-бейдж, миграция 190);
  // выключенные остаются на аккаунте: видны серым в панели, держат «занятость»
  // участников (один — в одной группе) и ждут повторного включения.
  const activeUserGroups = useMemo(() => userGroups.filter(g => g.enabled !== false), [userGroups]);
  // id участника → имя его группы: дизейбл чекбоксов в режиме выбора (тултип
  // «Уже в группе …») — «один участник — одна группа» (плюс серверный 409).
  const userGroupBusy = useMemo(() => {
    const m = new Map<string, string>();
    for (const g of userGroups) for (const id of g.member_ids) m.set(id, g.name);
    return m;
  }, [userGroups]);
  // Свободные сущности текущего среза — участники строки «Без группы»: её
  // дрилл-даун идёт объединением по этим id (как у групп). Считаем от ВКЛЮЧЁННЫХ
  // групп (не от userGroupBusy): участник выключенной группы в таблице стоит
  // обычной строкой в «Без группы», и дрилл обязан его видеть — иначе строка и
  // её дрилл расходятся (userGroupBusy остаётся про «занятость» при создании).
  const userGroupFreeIds = useMemo(() => {
    const inActive = new Set<string>();
    for (const g of activeUserGroups) for (const id of g.member_ids) inActive.add(id);
    return (data?.rows ?? [])
      .map((r: MergedRow) => r.dimensionId)
      .filter((id: string) => !inActive.has(id));
  }, [data?.rows, activeUserGroups]);

  // Режим создания группы чекбоксами в строках (правка Серёги 31.07 №2):
  // состояние живёт здесь (таблица и инлайн-панель — разные ветки рендера).
  const [groupSelectMode, setGroupSelectMode] = useState(false);
  const [groupSelectIds, setGroupSelectIds] = useState<Set<string>>(new Set());
  const exitGroupSelect = useCallback(() => {
    setGroupSelectMode(false);
    setGroupSelectIds(new Set());
  }, []);
  // Esc выходит из режима выбора (общий стек оверлеев; инпут названия в
  // GroupSelectPanel гасит Esc сам — preventDefault — и зовёт onCancel).
  useEscapeClose(exitGroupSelect, groupSelectMode);
  // Смена измерения (менеджеры ↔ товарные группы kc/by_max) — выбор неактуален.
  useEffect(() => { exitGroupSelect(); }, [userGroupsKey, exitGroupSelect]);

  // Строки «только в прошлом периоде» (compOnly, баг 22.12) нужны, когда видно «Пред.»: тогда сумма отделов = «Итого».
  // Без сравнения на экране это строки из одних нулей — прячем (на «Итого · Тек.» они не влияют: там нули).
  const showsComparison = comparisonDisplay !== 'current' || Object.values(metricDisplayModes).some(v => v !== 'current');
  const tableRows = useMemo<MergedRow[]>(() => {
    const rows = (data?.rows as MergedRow[] | undefined) ?? [];
    return showsComparison ? rows : rows.filter(r => !r.compOnly);
  }, [data?.rows, showsComparison]);

  const { displayRows, searchOpen } = useMemo(() => {
    // Пользовательские группы (задача 2653, этап 2 — работают при ЛЮБОЙ
    // группировке): участники заранее схлопнуты в синтетические строки, поэтому
    // подытоги отделов/филиалов их НЕ задваивают (участник живёт только внутри
    // строки группы). Строка группы с общим отделом/филиалом остаётся внутри
    // него; «сборная» из разных — поднимается на верхний уровень с пометкой.
    let grouped: GroupedMergedRow[];
    // Строки «группа × отдел» (pgSplit) в пользовательские группы товаров не собираем: участники групп —
    // id товарных групп, а строка — их пара с отделом; подытоги отделов и так их сводят.
    if (!sourceMode && !pgSplit && !periodMode && !clientMode && activeUserGroups.length > 0) {
      // «Без группы» — только при grouping='none' (решение выше, у applyUserGroups).
      const applied = applyUserGroups(tableRows, activeUserGroups, groupingMetrics, grouping === 'none');
      if (grouping === 'none' || grouping === 'total') {
        grouped = grouping === 'none' ? applied : applyClientGrouping(applied, grouping, groupingMetrics);
      } else {
        const fits = (r: GroupedMergedRow) =>
          !r.dimensionId.startsWith('__ugroup__')
          || (grouping === 'team' ? r.teamId !== null : r.branchName !== null);
        const inRows = applied.filter(fits);
        const hoisted = applied
          .filter(r => !fits(r))
          .map(r => ({ ...r, dimensionName: `${r.dimensionName} · сборная` }));
        grouped = [...hoisted, ...applyClientGrouping(inRows, grouping, groupingMetrics)];
      }
    } else {
      // Строки маркетингового отчёта — не люди: «N чел.» у подытога отдела не пишем.
      grouped = applyClientGrouping(tableRows, viewGrouping, groupingMetrics, sourceMode || pgSplit ? null : 'чел.');
    }
    if (!search.trim()) return { displayRows: grouped, searchOpen: null };
    const q = search.trim().toLowerCase();
    // Поиск и по короткому логину менеджера (п.3 правок 09.07/2): dimensionSubtitle
    // хранит short_login ТОЛЬКО в отчёте по менеджерам (см. byManagers.ts) — для
    // прочих отчётов это поле либо не задано, либо содержит другой текст, не мешает.
    const matchesSearch = (r: { dimensionName: string; dimensionSubtitle?: string; responsibleName?: string | null }) =>
      r.dimensionName.toLowerCase().includes(q) || (r.dimensionSubtitle ?? '').toLowerCase().includes(q)
      || (r.responsibleName ?? '').toLowerCase().includes(q);
    const found = searchRows(grouped, matchesSearch, grouping === 'none');
    return { displayRows: found.rows, searchOpen: { query: q, ids: found.ids } };
  }, [tableRows, grouping, viewGrouping, search, groupingMetrics, sourceMode, pgSplit, activeUserGroups]);

  // Общее число отделов — только для диагноз-пилюли составного empty state (задача
  // 1698, кейс 10Б). Тот же queryKey, что у DepartmentPicker внутри FilterBar — React
  // Query дедуплицирует запрос, второго похода в сеть не будет.
  const { data: orgStructureData } = useQuery({
    queryKey: ['org-structure'],
    queryFn: () => fetch('/api/catalog/org-structure').then(r => r.json()),
    staleTime: 5 * 60 * 1000,
  });
  const totalDepartments = useMemo(
    () => orgStructureData?.tree ? countAllDepartmentIds(orgStructureData.tree) : undefined,
    [orgStructureData]
  );

  // «Сбросить фильтры» из empty state (задача 1698, кейс 10Б): сбрасывает поиск —
  // это обязательный минимум (именно поиск обычно и даёт 0 строк, см. мокап) — и
  // фильтры сделок, которые реально отсекают строки (тип сделки/клиента,
  // «нерабочее время», цветовой фильтр метрики). НЕ трогает период и выбранные
  // метрики (явно запрещено брифом) и НЕ трогает departmentIds — отделы спорно
  // считать «фильтром отчёта» (это скорее срез, чем фильтр очистки; сброс молча
  // расширил бы выборку на отделы, которые пользователь мог убрать намеренно) —
  // решение отмечено в отчёте задачи, при необходимости расширить это отдельная
  // правка с явным подтверждением владельца.
  const handleResetReportFilters = useCallback(() => {
    setSearch('');
    setDealScope('all');
    setClientType('all');
    setCreatedTimeFilter('all');
    setFirstTouchFilter('all');
    setMetricFilters({});
    setAttrFilter({ project: [], channel: [], kind: [] });
  }, [setAttrFilter]);

  // Строка маркетингового отчёта «значение × отдел» (группировка по отделам) — в заголовке
  // дрилла добавляем отдел, иначе «Авито» из разных отделов не различить.
  const drillName = useCallback((id: string, name: string) => {
    if (!(teamSplit && id.includes('@@')) && !(attrSplit && id.includes('##'))) return name;
    const team = (data?.rows as MergedRow[] | undefined)?.find(r => r.dimensionId === id)?.teamName;
    return team ? `${name} · ${team}` : name;
  }, [teamSplit, attrSplit, data]);

  const applyRowClick = useCallback(
    (id: string, name: string) => {
      // «Ответы на запросы»: клик по имени строки — все её запросы (как ячейка «Все запросы»).
      if (RESPONSE_SLUGS.includes(reportSlug)) { applyCellClickRef.current?.(id, name, 'sp_req_all'); return; }
      // Агрегированные строки отделов внутри филиала → сделки отдела
      if (id.startsWith('__ugroup__')) {
        // Этап 2 (задача 2653): список сделок ВСЕХ участников группы —
        // объединение по managerIds/productGroups (паттерн дрилла отделов).
        const g = userGroups.find(x => `__ugroup__${x.id}` === id);
        if (!g) return;
        setDrilldown({ id: g.member_ids.join(','), name, kind: dimensionType === 'manager' ? 'managers' : 'productGroups' });
        return;
      }
      if (id.startsWith('__team__')) setDrilldown({ id: id.slice('__team__'.length), name, kind: 'team' });
      else if (id.startsWith('__branch__')) setDrilldown({ id: id.slice('__branch__'.length), name, kind: 'branch' });
      else setDrilldown({ id, name: drillName(id, name) });
    },
    // userGroups/dimensionType — дрилл пользовательских групп (задача 2653, этап 2)
    [userGroups, dimensionType, reportSlug, drillName]
  );

  // Клик по #логину менеджера (dimensionSubtitle) — только в отчёте «по менеджерам»
  // (в остальных отчётах ReportTable либо не получает onSubtitleClick вовсе, либо
  // dimensionSubtitle означает что-то другое — см. проп в ReportTable.tsx).
  // Карточка 10.0 (задача владельца 29.07): панель заменена страницей /manager/[id];
  // период отчёта передаётся через query, чтобы ЛК открылся на том же периоде.
  const handleSubtitleClick = useCallback(
    (id: string, name: string) => {
      const qs = new URLSearchParams({
        name,
        from: period.from.toISOString(),
        to: period.to.toISOString(),
      });
      router.push(`/manager/${id}?${qs}`);
    },
    [router, period]
  );

  // «Поставить задачу» (Задачник, ТЗ ai_docs/fresh_docs/TASKER_SPEC.md) — из ЛЮБОЙ строки отчёта и ЛЮБОГО уровня
  // дриллдауна (встреча владельца 21.12: «из товарной группы так же, как на менеджера… из любого уровня отчёта»).
  // Что ставить — решает features/reports/rowTask.ts (planRowTask): в строке есть менеджер (сам, внутри группы, группа у
  // менеджера, команда) → задача менеджеру, тема — группа строки (шкала КЦ) или колонка сортировки; менеджера нет →
  // «Задача по товару» (группа) / «Задача РОПу» (источник, период) с цифрами строки. Путь дрилла — в описание задачи.
  // Права: менеджеру — action.tasker.assign; РОПу/по товару — GET /api/tasker/rop-task → allowed (решает сервер);
  // режим просмотра (роль «Маркетолог») — кнопок нет вовсе. Срез данных режет сервер (кому можно ставить — его список).
  const readOnly = useReadOnly();
  const canAssignTasks = !readOnly && hasPerm(currentUser ?? null, 'action.tasker.assign');
  const ropOptsQ = useQuery({ queryKey: ROP_OPTIONS_KEY, queryFn: fetchRopTaskOptions, staleTime: 5 * 60_000, retry: false,
    enabled: canAssignTasks });
  const rowTaskCaps = useMemo<RowTaskCaps>(() => ({ manager: canAssignTasks, rop: canAssignTasks && !!ropOptsQ.data?.allowed }), [canAssignTasks, ropOptsQ.data]);
  const [managerTask, setManagerTask] = useState<{
    managerIds: string[]; productGroup: { id: string; name: string } | null; contextNote: string;
    period: { from: string; to: string }; names: SearchSelectOption[];
  } | null>(null);
  const [productTask, setProductTask] = useState<RopProductContext | null>(null);
  const openRowTask = useCallback((input: Omit<RowTaskInput, 'reportTitle'>) => {
    const plan = planRowTask({ ...input, reportTitle: titleValue || title }, rowTaskCaps);
    if (!plan) return;
    if (plan.kind === 'rop') {
      setProductTask({ metricId: plan.metricId, label: plan.label, period: input.period, figures: plan.figures });
      return;
    }
    const names: SearchSelectOption[] = [input.row, input.parent]
      .filter((r): r is RowTaskRow => !!r && r.kind === 'manager' && /^\d+$/.test(r.id))
      .map(r => ({ value: r.id, label: r.name }));
    setManagerTask({ managerIds: plan.managerIds, productGroup: plan.productGroup, contextNote: plan.contextNote, period: input.period, names });
  }, [rowTaskCaps, title, titleValue]);
  // Строка основной таблицы. «По менеджерам» — задача менеджеру (команда → все её менеджеры, исполнитель — РОП);
  // остальные разрезы — РОПу / по товару. «По клиентам» — нет: в описание ушли бы данные клиента.
  const mainRowKind: RowTaskRow['kind'] = dimensionType === 'manager' ? 'manager' : dimensionType === 'product-group' ? 'product-group' : 'other';
  const mainRowTaskOn = dimensionType === 'client' ? false : dimensionType === 'manager' ? rowTaskCaps.manager : rowTaskCaps.rop;
  const handleCreateTask = useCallback((id: string, name: string) => {
    const rows = (data?.rows as MergedRow[] | undefined) ?? [];
    const row = rows.find(r => r.dimensionId === id);
    const team = id.startsWith('__team__') ? id.slice('__team__'.length) : null;
    // «группа@@отдел» (группировка по отделу у товарных групп/источников): тема — сама группа, отдел — в путь описания.
    const split = splitSourceRowId(splitAttrRowId(id).value);
    const splitTeam = split.teamId ? row?.teamName ?? 'Без отдела' : null;
    const scope = [splitTeam ? `отдел «${splitTeam}»` : null, departmentIds.length ? 'выбранные отделы' : null].filter(Boolean).join(', ');
    openRowTask({
      row: { kind: mainRowKind, id: split.value, name },
      teamManagerIds: team === null ? undefined
        : rows.filter(r => !r.dimensionId.startsWith('__') && (r.teamId ?? '__no_team__') === team).map(r => r.dimensionId),
      productGroupMode,
      period: { from: ymdLocal(period.from), to: ymdLocal(period.to) },
      figures: row ? (orderedMetrics as Metric[]).slice(0, 12)
        .map(m => ({ label: m.nameRu, value: formatValue(row.deltas[m.id]?.current ?? null, m.dataType, m.decimalPlaces) })) : [],
      scopeNote: scope || null,
    });
  }, [data, orderedMetrics, period, departmentIds, productGroupMode, mainRowKind, openRowTask]);
  const taskManagerOptions = useMemo(() => {
    if (managerTask === null) return [];
    const seen = new Set<string>();
    const out: SearchSelectOption[] = [];
    for (const o of managerTask.names) { seen.add(o.value); out.push(o); }
    if (dimensionType === 'manager') for (const r of (data?.rows as MergedRow[] | undefined) ?? []) {
      if (r.dimensionId.startsWith('__') || seen.has(r.dimensionId)) continue;
      seen.add(r.dimensionId);
      out.push({ value: r.dimensionId, label: r.dimensionName, hint: r.teamName });
    }
    return out;
  }, [managerTask, data, dimensionType]);

  const applyCellClick = useCallback(
    (id: string, name: string, metricId: string) => {
      const m = catalogMetrics.find((x: { id: string }) => x.id === metricId)
        ?? availableMetrics.find((x: { id: string }) => x.id === metricId);
      // Звонки логистов (#8314): дрилл — список звонков строки (логист / регион / все).
      if (REALIZATION_SLUGS.includes(reportSlug) && isCallMetric(metricId)) {
        const scope = id === '__total__' || (id.startsWith('__') && !id.startsWith('__team__')) ? ''
          : id.startsWith('__team__') ? `region=${encodeURIComponent(id.slice('__team__'.length))}`
          : reportSlug === REGIONS_SLUG ? `region=${encodeURIComponent(id)}` : `logist=${encodeURIComponent(id)}`;
        // Каталог метрики «Реализации» не отдаёт, а в data.metrics — только выбранные колонки.
        setCallsDrill({ scope, name, metricId, metricName: m?.nameRu ?? LOGIST_METRICS.find(x => x.id === metricId)?.nameRu });
        return;
      }
      // «Ответы на запросы» (методика Панели снабжения): дрилл — список задач панели
      // (/api/realizations/supply/tasks), а не сделок. Строка снабженца → user=<uid>,
      // проекта-категории → group=<id>, итог региона/департамента → region/dept.
      // Строка «Не снабженцы» (uid 0) в панели в списки не попадает — клик не открывает ничего.
      if (RESPONSE_SLUGS.includes(reportSlug)) {
        const pick = spPickKey(metricId);
        if (!pick) return;
        const filter: Record<string, string> = {};
        if (id === '__total__') { /* без фильтра */ }
        else if (id.startsWith('__branch__')) filter.region = id.slice('__branch__'.length);
        else if (id.startsWith('__team__')) filter.dept = id.slice('__team__'.length);
        else if (id.startsWith('__')) return;
        else if (reportSlug === RESPONSE_SLUG) { if (id === '0') return; filter.user = id; }
        else filter.group = id;
        setTasksDrill({ filter, metric: pick, name, metricName: m?.nameRu });
        return;
      }
      // Групповые строки и «Итого» открывают плоский список сделок всего среза
      if (id.startsWith('__ugroup__')) {
        // «Без группы» (31.07 №1): дрилл по объединению всех свободных сущностей —
        // тот же механизм managerIds/productGroups, что у обычных user-групп.
        const memberIds = id === NOGROUP_ROW_ID
          ? userGroupFreeIds
          : id.startsWith(`${NOGROUP_ROW_ID}:`)
            // «Без группы» ВНУТРИ отдела (18.08): свободные сущности именно этого
            // отдела — ключ отдела зашит в id строки после двоеточия.
            ? (data?.rows ?? [])
                .filter((r: MergedRow) => !userGroupBusy.has(r.dimensionId)
                  && (r.teamId ?? '__no_team__') === id.slice(NOGROUP_ROW_ID.length + 1))
                .map((r: MergedRow) => r.dimensionId)
            : userGroups.find(x => `__ugroup__${x.id}` === id)?.member_ids ?? [];
        if (memberIds.length === 0) return;
        setDrilldown({ id: memberIds.join(','), name, metricId, metricName: m?.nameRu, kind: dimensionType === 'manager' ? 'managers' : 'productGroups' });
        return;
      }
      if (id === '__total__') {
        setDrilldown({ id: '__all__', name: 'Итого', metricId, metricName: m?.nameRu, kind: 'total' });
      } else if (id.startsWith('__team__')) {
        setDrilldown({ id: id.slice('__team__'.length), name, metricId, metricName: m?.nameRu, kind: 'team' });
      } else if (id.startsWith('__branch__')) {
        setDrilldown({ id: id.slice('__branch__'.length), name, metricId, metricName: m?.nameRu, kind: 'branch' });
      } else {
        setDrilldown({ id, name: drillName(id, name), metricId, metricName: m?.nameRu });
      }
    },
    [catalogMetrics, availableMetrics, userGroups, userGroupFreeIds, dimensionType, reportSlug, data, drillName]
  );

  // «График из отчёта» (фича Серёги 01.08): открыть график динамики метрики для
  // строки/группы/«Итого». Чтобы график ГАРАНТИРОВАННО бился с ячейкой, ограничение
  // строки передаётся ЯВНО: by-managers — список manager-id (для отдела/филиала/
  // пользовательской группы/Итого — участники видимого отчёта: так же учитываются
  // отделы и тип аккаунта, отфильтрованные на этом слое); by-product-groups —
  // товарная группа строки (тот же buildProductGroupFilter на сервере).
  const applyMetricChart = useCallback(
    (id: string, name: string, metricId: string) => {
      const findRow = (rs: GroupedMergedRow[]): MergedRow | undefined => {
        for (const r of rs) {
          if (r.dimensionId === id) return r;
          if (r.children) { const c = findRow(r.children as GroupedMergedRow[]); if (c) return c; }
        }
        return undefined;
      };
      const cellValue = id === '__total__'
        ? (data?.totals?.[metricId]?.current ?? null)
        : (findRow(displayRows as GroupedMergedRow[])?.deltas?.[metricId]?.current ?? null);
      let managerIds: string[] | undefined;
      let pgRowId: string | undefined;
      const baseRows: MergedRow[] = (data?.rows ?? []) as MergedRow[];
      if (clientMode) {
        if (id !== '__total__') {
          alert('График по строке-клиенту пока не поддержан — используйте иконку в заголовке метрики («Итого»)');
          return;
        }
      } else if (periodMode) {
        // Строка — сам период: график «динамика одного месяца» смысла не имеет,
        // вся таблица УЖЕ является этой динамикой. Для «Итого» — обычный график
        // метрики за весь диапазон отчёта.
        if (id !== '__total__') {
          alert('Строка этого отчёта — сам период; график динамики есть в заголовке метрики («Итого»)');
          return;
        }
      } else if (sourceMode) {
        // Разрез источников: строка ≠ менеджер/группа — поддержан только «Итого»
        // (фильтры источников в серию пока не транслируются — осознанное ограничение v1).
        if (id !== '__total__') { alert('График по строкам источников пока не поддержан — используйте иконку в заголовке метрики («Итого»)'); return; }
      } else if (reportSlug === 'by-managers') {
        if (id === '__total__') managerIds = baseRows.map(r => r.dimensionId);
        else if (id.startsWith('__team__')) { const t = id.slice(8); managerIds = baseRows.filter(r => (r.teamId ?? '__no_team__') === t).map(r => r.dimensionId); }
        else if (id.startsWith('__branch__')) { const b = id.slice(10); managerIds = baseRows.filter(r => (r.branchName ?? 'СПб') === b).map(r => r.dimensionId); }
        else if (id === NOGROUP_ROW_ID) managerIds = userGroupFreeIds;
        else if (id.startsWith('__ugroup__')) managerIds = userGroups.find(x => `__ugroup__${x.id}` === id)?.member_ids ?? [];
        else managerIds = [id];
        if (managerIds !== undefined && managerIds.length === 0) return;
      } else if (RESPONSE_SLUGS.includes(reportSlug)) {
        if (id !== '__total__') { alert('График по строке этого отчёта пока не поддержан — используйте иконку в заголовке метрики («Итого»)'); return; }
      } else if (REALIZATION_SLUGS.includes(reportSlug)) {
        if (id !== '__total__') { alert('График по строке логиста пока не поддержан — используйте иконку в заголовке метрики («Итого»)'); return; }
      } else if (reportSlug === 'by-product-groups') {
        if (id.includes('@@') || id.includes('##')) {
          // «группа × отдел»: серия графика отдел не режет — показала бы всю группу.
          alert('График по строке «группа × отдел» пока не поддержан — снимите группировку по отделам или используйте «Итого»');
          return;
        }
        if (id !== '__total__' && !id.startsWith('__')) {
          // kc: '__none__' уже в id; by_max: строковое имя head-группы (включая «Без группы»).
          pgRowId = productGroupMode === 'by_max' && id === 'Без группы' ? 'Без группы' : id;
        } else if (id !== '__total__') {
          return; // групповые строки этого разреза графику пока не учим
        }
      }
      setChartTarget({ metricId, dimensionId: id, dimensionName: name, managerIds, productGroupId: pgRowId, cellValue });
    },
    [data?.rows, data?.totals, displayRows, reportSlug, sourceMode, periodMode, productGroupMode, userGroups, userGroupFreeIds, userGroupBusy],
  );

  // ── Дрилл/график ⇄ URL (задача #8126) ─────────────────────────────────────
  const applyCellClickRef = useRef<typeof applyCellClick | null>(null);
  applyCellClickRef.current = applyCellClick;
  const rowNameOf = useCallback((id: string): string => {
    if (id === '__total__') return 'Итого';
    const walk = (rs: GroupedMergedRow[]): string | null => {
      for (const r of rs) {
        if (r.dimensionId === id) return r.dimensionName;
        if (r.children) { const c = walk(r.children as GroupedMergedRow[]); if (c) return c; }
      }
      return null;
    };
    return walk(displayRows as GroupedMergedRow[]) ?? userGroups.find(g => `__ugroup__${g.id}` === id)?.name ?? 'Строка отчёта';
  }, [displayRows, userGroups]);
  // Сводка логистов / регионы: дрилл = список «Заявки» с фильтром строки (и статусом
  // метрики, где он однозначен) — это отдельная страница со своим адресом.
  const openRealizationRequests = useCallback((id: string, metricId: string | null) => {
    const qs = new URLSearchParams({ period: `${period.from.toISOString()},${period.to.toISOString()}` });
    if (id !== '__total__' && !id.startsWith('__')) qs.set(reportSlug === REGIONS_SLUG ? 'region' : 'logist', id);
    else if (id.startsWith('__team__')) qs.set('region', id.slice('__team__'.length));
    const st = metricId ? LOGIST_DRILL_STATUS[metricId] : undefined;
    if (st) qs.set('status', st);
    router.push(`/realizations/requests?${qs}`);
  }, [period, reportSlug, router]);
  const handleRowClick = useCallback((id: string) => {
    if (REALIZATION_SLUGS.includes(reportSlug)) { openRealizationRequests(id, null); return; }
    // «По клиентам»: имя клиента → его карточка (как в канбане повторных), а не список сделок;
    // дрилл по показателю остаётся за кликом по числу (handleCellClick).
    if (clientMode && /^[1-9]\d*$/.test(id)) { patchUrl({ client: id, drill: null, drillMetric: null }); return; }
    patchUrl({ drill: id, drillMetric: null });
  }, [patchUrl, reportSlug, openRealizationRequests, clientMode]);
  const handleCellClick = useCallback((id: string, _name: string, metricId: string) => {
    // Звонки (#8314) — своя панель со своим адресом (?drill=&drillMetric=lc_…), остальное — список «Заявки».
    if (REALIZATION_SLUGS.includes(reportSlug) && !isCallMetric(metricId)) { openRealizationRequests(id, metricId); return; }
    patchUrl({ drill: id, drillMetric: metricId });
  }, [patchUrl, reportSlug, openRealizationRequests]);
  const handleMetricChart = useCallback((id: string, _name: string, metricId: string) => patchUrl({ chart: id, chartMetric: metricId }), [patchUrl]);
  const closeDrillUrl = useCallback(() => patchUrl({ drill: null, drillMetric: null }), [patchUrl]);
  const closeChartUrl = useCallback(() => patchUrl({ chart: null, chartMetric: null }), [patchUrl]);
  const appliedDrill = useRef<string | null>(null);
  const drillKey = drillParam ? `${drillParam}|${drillMetricParam ?? ''}` : null;
  useEffect(() => {
    if (!drillKey || !drillParam) {
      if (appliedDrill.current) { appliedDrill.current = null; setDrilldown(null); setTasksDrill(null); setCallsDrill(null); }
      return;
    }
    if (appliedDrill.current === drillKey || !data) return; // ждём строки — нужны имя и состав групп
    appliedDrill.current = drillKey;
    setDrilldown(null); setTasksDrill(null); setCallsDrill(null);
    const name = rowNameOf(drillParam);
    if (drillMetricParam) applyCellClick(drillParam, name, drillMetricParam);
    else applyRowClick(drillParam, name);
  }, [drillKey, data]); // eslint-disable-line react-hooks/exhaustive-deps
  const appliedChart = useRef<string | null>(null);
  const chartKey = chartParam && chartMetricParam ? `${chartParam}|${chartMetricParam}` : null;
  useEffect(() => {
    if (!chartKey || !chartParam || !chartMetricParam) {
      if (appliedChart.current) { appliedChart.current = null; setChartTarget(null); }
      return;
    }
    if (appliedChart.current === chartKey || !data) return;
    appliedChart.current = chartKey;
    applyMetricChart(chartParam, rowNameOf(chartParam), chartMetricParam);
  }, [chartKey, data]); // eslint-disable-line react-hooks/exhaustive-deps

  // Экспорт отчёта (задача 1706): буфер (TSV)/Excel/PDF/PNG — единый снимок таблицы
  // (buildExportTable, features/reports/lib/tableExport.ts) форматирует значения ПО ТИПУ
  // МЕТРИКИ (percent/money/...), один источник форматирования на все 4 способа
  // экспорта — раньше «Копировать» форматировал проценты как «человеческое» число
  // (14.5), из-за чего в Excel с процентным форматом ячейки оно домножалось ещё раз на
  // 100 (1450%). Теперь проценты — доля (0.145) везде.
  // Окно дрилл-дауна в отчёте «По периодам»: границы самого бакета, обрезанные
  // периодом отчёта (крайний бакет бывает неполным — тогда и в ячейке, и в списке
  // сделок должна быть одна и та же часть месяца). Сравнение — ПОЛНЫЙ сдвинутый
  // бакет, ровно та же база, что у колонки «Пред.» в строке (см. роут by-periods).
  const drilldownPeriod = useMemo(() => {
    if (!periodMode || !drilldown || !/^\d{4}-\d{2}-\d{2}$/.test(drilldown.id)) return null;
    const b = bucketRange(drilldown.id, periodUnit);
    return {
      from: b.from > period.from ? b.from : period.from,
      to: b.to < period.to ? b.to : period.to,
    };
  }, [periodMode, drilldown, periodUnit, period]);
  const drilldownComparison = useMemo(() => {
    if (!periodMode || !drilldown || !/^\d{4}-\d{2}-\d{2}$/.test(drilldown.id)) return null;
    const cmp = comparisonBucketOf(drilldown.id, periodUnit, compareMode);
    return cmp ? bucketRange(cmp, periodUnit) : null;
  }, [periodMode, drilldown, periodUnit, compareMode]);

  const dimensionColumnLabel = clientMode
    ? 'Клиент'
    : periodMode
    ? 'Период'
    : sourceMode
    ? sourceDimLabelOf(sourceDimension)
    : reportSlug === 'by-product-groups' ? 'Товарная группа'
    : reportSlug === RESPONSE_SLUG ? 'Снабженец'
    : reportSlug === RESPONSE_CATEGORIES_SLUG ? 'Категория'
    : reportSlug === REGIONS_SLUG ? 'Регион'
    : REALIZATION_SLUGS.includes(reportSlug) ? 'Логист' : 'Менеджер';

  // Ref на корневой прокручиваемый div таблицы (ReportTable.tsx) — нужен PNG/PDF-снимку
  // (captureTableNode временно разворачивает его в overflow:visible на время снимка,
  // чтобы захватить ВЕСЬ скроллируемый контент длинного отчёта, не только вьюпорт).
  const tableContainerRef = useRef<HTMLDivElement>(null);

  // Восстановление позиции скролла при переключении вкладок отчётов (задача
  // 2947, П2.12): захват — в handleTabSelect/handleTabAdd (ДО ухода со
  // вкладки, пока containerRef ещё смотрит на её DOM). Здесь — только
  // восстановление, один раз на каждую активацию вкладки, и не раньше, чем
  // данные новой вкладки догрузились (иначе scrollHeight ещё не тот и
  // scrollTop молча схлопнется в 0). lastScrollRestoredForRef — защита от
  // повторной перемотки на ту же сохранённую позицию при каждом ре-рендере
  // (иначе любая последующая прокрутка пользователем внутри той же вкладки
  // откатывалась бы назад).
  const lastScrollRestoredForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!tabsStore || isFetching) return;
    const active = tabsStore.tabs.find(t => t.id === tabsStore.activeId);
    if (!active || lastScrollRestoredForRef.current === active.id) return;
    lastScrollRestoredForRef.current = active.id;
    const node = tableContainerRef.current;
    if (!node) return;
    const target = active.scrollTop ?? 0;
    node.scrollTop = target;
    // Тот же приём, что и restore скролла между вкладками ЛК
    // (ManagerCardPage.tsx) — живая проверка на dev-стенде задачи 2947
    // показала, что даже после !isFetching таблица иногда дорастает по
    // высоте на кадр позже (виртуализация строк/поздний layout), и scrollTop
    // клэмпится ниже сохранённого. Переприменяем ещё несколько кадров.
    let frames = 0;
    const raf = () => {
      if (frames++ > 15 || !tableContainerRef.current) return;
      const n = tableContainerRef.current;
      if (n.scrollTop < target && n.scrollHeight - n.clientHeight >= target) n.scrollTop = target;
      requestAnimationFrame(raf);
    };
    requestAnimationFrame(raf);
  }, [tabsStore, isFetching]);

  const buildCurrentExportTable = useCallback(() => {
    return buildExportTable({
      dimensionLabel: dimensionColumnLabel,
      metrics: orderedMetrics as Metric[],
      rows: displayRows as unknown as ExportSourceRow[],
      totals: (data?.totals ?? null) as ExportTotals | null,
      grouping: viewGrouping,
      metricDecimalOverrides,
    });
  }, [dimensionColumnLabel, orderedMetrics, displayRows, data?.totals, viewGrouping, metricDecimalOverrides]);

  const exportFilenameBase = useMemo(
    () => buildExportFilename(title, period),
    [title, period]
  );

  const handleCopyTable = useCallback(async () => {
    const table = buildCurrentExportTable();
    await navigator.clipboard.writeText(tableToTsv(table));
  }, [buildCurrentExportTable]);

  const handleExportExcel = useCallback(async () => {
    const table = buildCurrentExportTable();
    await exportTableToExcel(table, exportFilenameBase);
  }, [buildCurrentExportTable, exportFilenameBase]);

  const handleExportPng = useCallback(async () => {
    const node = tableContainerRef.current;
    if (!node) throw new Error('Таблица ещё не отрисована');
    await exportNodeToPng(node, exportFilenameBase);
  }, [exportFilenameBase]);

  const handleExportPdf = useCallback(async () => {
    const node = tableContainerRef.current;
    if (!node) throw new Error('Таблица ещё не отрисована');
    await exportNodeToPdf(node, exportFilenameBase);
  }, [exportFilenameBase]);

  const selectedMetricIds = metricIds.includes('all_core')
    ? availableMetrics.map((m: { id: string }) => m.id)
    : metricIds;

  const hasMixedDisplay = Object.keys(metricDisplayModes).length > 0;

  // Metric menu handlers
  function handleMetricDisplayModeChange(metricId: string, mode: ComparisonDisplay) {
    setMetricDisplayModes(prev => ({ ...prev, [metricId]: mode }));
  }

  // Быстрая кнопка «сравнение» в заголовке (п. Н5б спеки, ревизия): циклично переключает
  // режим ОДНОЙ метрики full → partial → compact → current → full. Данные
  // (comparison/delta/deltaPct) для всех метрик уже загружены вместе с current одним
  // фетчем — reports/run возвращает их всегда, независимо от режима отображения (см.
  // queryKey выше: metricDisplayModes/comparisonDisplay туда не входят). Поэтому
  // переключение — чистый re-render, БЕЗ обращения к сети и без refetch.
  const QUICK_CYCLE: ComparisonDisplay[] = ['full', 'partial', 'compact', 'current'];
  function handleMetricQuickCompareToggle(metricId: string) {
    const current = metricDisplayModes[metricId] ?? comparisonDisplay;
    const idx = QUICK_CYCLE.indexOf(current);
    const next = QUICK_CYCLE[(idx + 1) % QUICK_CYCLE.length];
    setMetricDisplayModes(prev => ({ ...prev, [metricId]: next }));
  }

  function handleMetricRemove(metricId: string) {
    // Only update display list — fetchedMetricIds unchanged, no re-fetch
    const next = selectedMetricIds.filter((id: string) => id !== metricId);
    setMetricIds(next);
    setMetricDisplayModes(prev => {
      const copy = { ...prev };
      delete copy[metricId];
      return copy;
    });
    setAccentedMetricIds(prev => prev.filter(id => id !== metricId));
    setBarMetricIds(prev => prev.filter(id => id !== metricId));
    setHeatmapMetricIds(prev => prev.filter(id => id !== metricId));
    setHeatmapInvertedIds(prev => prev.filter(id => id !== metricId));
    setMetricFilters(prev => {
      if (!(metricId in prev)) return prev;
      const copy = { ...prev };
      delete copy[metricId];
      return copy;
    });
  }

  // «Фильтр и сортировка» (правка владельца 09.07) — применяются сразу, без «Сохранить»,
  // как и остальные тумблеры HighlightEditor (pin/accent/bar/heatmap).
  function handleColorZoneChange(metricId: string, zone: string | null) {
    setMetricFilters(prev => ({ ...prev, [metricId]: { ...prev[metricId], colorZone: zone } }));
  }
  function handleConditionChange(metricId: string, cond: MetricConditionFilter | null) {
    setMetricFilters(prev => ({ ...prev, [metricId]: { ...prev[metricId], condition: cond } }));
  }
  // Только одна метрика может «сортировать по цвету» одновременно (комбинировать с
  // сортировкой по цвету сразу нескольких метрик бессмысленно — порядок строк один);
  // включение для одной метрики гасит флаг у всех остальных.
  function handleSortByColorToggle(metricId: string) {
    setMetricFilters(prev => {
      const turningOn = !prev[metricId]?.sortByColor;
      const next: MetricFilters = {};
      for (const [id, f] of Object.entries(prev)) next[id] = { ...f, sortByColor: false };
      next[metricId] = { ...(next[metricId] ?? {}), sortByColor: turningOn };
      return next;
    });
  }
  function handleFilterReset(metricId: string) {
    setMetricFilters(prev => {
      if (!(metricId in prev)) return prev;
      const next = { ...prev };
      delete next[metricId];
      return next;
    });
  }

  function handleMetricMoveLeft(metricId: string) {
    const ids = [...selectedMetricIds];
    const idx = ids.indexOf(metricId);
    if (idx <= 0) return;
    [ids[idx - 1], ids[idx]] = [ids[idx], ids[idx - 1]];
    setMetricIds(ids); // always keep explicit order, never collapse to 'all_core'
  }

  function handleMetricMoveRight(metricId: string) {
    const ids = [...selectedMetricIds];
    const idx = ids.indexOf(metricId);
    if (idx < 0 || idx >= ids.length - 1) return;
    [ids[idx], ids[idx + 1]] = [ids[idx + 1], ids[idx]];
    setMetricIds(ids); // always keep explicit order, never collapse to 'all_core'
  }

  function handleMetricReorder(draggedId: string, targetId: string) {
    const ids = [...selectedMetricIds];
    const from = ids.indexOf(draggedId);
    const to = ids.indexOf(targetId);
    if (from === -1 || to === -1 || from === to) return;
    const [moved] = ids.splice(from, 1);
    ids.splice(to, 0, moved);
    setMetricIds(ids); // always keep explicit order, never collapse to 'all_core'
  }

  // Контекст полноэкранного «Разбора метрики» (задача владельца 03.09) — для
  // кнопки «Подробнее» в «?» (MetricInfoBody через ReportTable/MetricPanel).
  // rows — только реальные строки (без подытогов/групп), значения ячеек — из
  // deltas текущего периода, «Итого» — из totals ответа.
  const breakdownRows = useMemo(() => {
    const out: { id: string; name: string }[] = [];
    const walk = (rs: GroupedMergedRow[]) => {
      for (const r of rs) {
        if (r.isGroup) { if (r.children) walk(r.children as GroupedMergedRow[]); }
        else out.push({ id: r.dimensionId, name: r.dimensionName });
      }
    };
    walk(displayRows as GroupedMergedRow[]);
    return out;
  }, [displayRows]);
  // Популяция «Итого» разбора — ВСЕ строки ответа (без поиска и без групп), см.
  // BreakdownReportContext.totalRowIds.
  const breakdownTotalRowIds = useMemo(() => {
    const out: string[] = [];
    const walk = (rs: GroupedMergedRow[]) => {
      for (const r of rs) {
        if (r.isGroup) { if (r.children) walk(r.children as GroupedMergedRow[]); }
        else out.push(r.dimensionId);
      }
    };
    walk(((data?.rows ?? []) as GroupedMergedRow[]));
    return out;
  }, [data?.rows]);
  const getBreakdownCellValue = useCallback((metricId: string, rowId: string | null): number | null => {
    if (rowId === null) return data?.totals?.[metricId]?.current ?? null;
    const find = (rs: GroupedMergedRow[]): MergedRow | undefined => {
      for (const r of rs) {
        if (r.dimensionId === rowId) return r;
        if (r.children) { const c = find(r.children as GroupedMergedRow[]); if (c) return c; }
      }
      return undefined;
    };
    // Сначала видимые строки, затем сырые (поиск по имени мог отфильтровать строку).
    const row = find(displayRows as GroupedMergedRow[]) ?? (data?.rows as MergedRow[] | undefined)?.find(r => r.dimensionId === rowId);
    return row?.deltas?.[metricId]?.current ?? null;
  }, [data?.totals, data?.rows, displayRows]);
  const breakdownCtx = useMemo<Omit<BreakdownReportContext, 'openBreakdown'>>(() => ({
    dimensionType,
    periodDimension: periodMode ? periodDimension : undefined,
    period, dealScope, clientType, productGroupMode, departmentIds, dealFilters: reportDealFilters, accountType, dealFields,
    rows: breakdownRows,
    totalRowIds: breakdownTotalRowIds,
    getCellValue: getBreakdownCellValue,
  }), [dimensionType, periodMode, periodDimension, period, dealScope, clientType, productGroupMode, departmentIds, reportDealFilters, accountType, dealFields, breakdownRows, breakdownTotalRowIds, getBreakdownCellValue]);

  return (
    <MetricBreakdownProvider value={breakdownCtx}>
    <div className="flex flex-col h-full overflow-hidden">
      {tabsStore && (
        <ReportTabsBar
          tabs={tabsStore.tabs}
          activeId={tabsStore.activeId}
          onSelect={handleTabSelect}
          onClose={handleTabClose}
          onAdd={handleTabAdd}
          onRename={handleTabRename}
          onReorder={handleTabReorder}
        />
      )}
      <div className="px-6 pt-4 pb-2 border-b border-[var(--color-border)] bg-[var(--color-bg-surface)]">
        {renamingTitle ? (
          <input
            autoFocus
            value={titleValue}
            onChange={e => setTitleValue(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') commitTitleRename();
              if (e.key === 'Escape') { e.preventDefault(); setRenamingTitle(false); setTitleValue(title); }
            }}
            onBlur={commitTitleRename}
            className="text-lg font-semibold text-[var(--color-text)] bg-[var(--color-bg)] border border-[var(--color-accent)] rounded-[7px] px-2 py-0.5 outline-none w-full max-w-md"
          />
        ) : (
          <div className="group inline-flex items-center gap-2">
            <h1 className="text-lg font-semibold text-[var(--color-text)]">{title}</h1>
            {/* Кнопки переименования/удаления — задача 1605, финальное решение
                владельца: карандаш+корзинка убраны из сайдбара, живут тут, по
                hover на заголовок открытого отчёта. Стиль — квадратные кнопки
                с рамкой из шапки колонок таблицы (ReportTable.tsx, полоска
                настроек метрики: rounded-[7px] border, сегменты с общим
                бордером) — тот же паттерн, что раньше применялся в сайдбаре. */}
            {canManageReport && (
              <div className="hover-reveal flex items-stretch h-6 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-bg-surface)] overflow-hidden shadow-[0_1px_2px_rgba(33,37,41,0.06)]">
                <button
                  onClick={() => setRenamingTitle(true)}
                  className="w-7 flex-shrink-0 flex items-center justify-center border-r border-[var(--color-border)] text-[var(--color-text-muted)] hover:bg-[var(--color-bg)] hover:text-[var(--color-accent)] transition-colors"
                  title="Переименовать"
                >
                  <Pencil size={13} />
                </button>
                <button
                  onClick={handleDeleteReport}
                  className="w-7 flex-shrink-0 flex items-center justify-center text-[var(--color-text-muted)] hover:bg-[var(--color-bg)] hover:text-[var(--color-negative)] transition-colors"
                  title="Удалить"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Плашка расхождения (задача 2881): текущий вид отличается от того, что
          сохранено в БД для этого отчёта — снапшот вкладки в localStorage
          (reportTabs.ts) по замыслу побеждает пресет на каждом монтировании,
          и без этой строки пользователь не понимает, ПОЧЕМУ. Спокойный
          информационный тон (тот же warning-токен, что «заявка у руководителя»
          в ManagerTabs.tsx — не алярм-красный), один ряд на десктопе; на узких
          экранах текст и кнопка переносятся друг под друга, не обрезаются и не
          вылезают за край (проверено на 375px). */}
      {isSavedPreset && presetDiff.length > 0 && (
        <div
          role="status"
          className="flex flex-col sm:flex-row sm:items-center gap-x-3 gap-y-1.5 px-4 sm:px-6 py-2 border-b text-[13px] leading-snug"
          style={{
            borderColor: 'color-mix(in srgb, var(--color-warning, #e8590c) 30%, transparent)',
            backgroundColor: 'color-mix(in srgb, var(--color-warning, #e8590c) 8%, transparent)',
          }}
        >
          <span className="flex items-center gap-1.5 min-w-0 text-[var(--color-text)]">
            <Info size={14} style={{ color: 'var(--color-warning, #e8590c)' }} className="shrink-0" />
            {/* Список отличий — текстом, не только в title: на таче подсказки нет,
                а «у меня 21 группа, у коллеги 64» объясняется именно им (19.10). */}
            <span className="min-w-0">
              Вид отличается от сохранённого отчёта
              <span className="text-[var(--color-text-muted)]">: {presetDiff.join(', ')}</span>
            </span>
          </span>
          <button
            onClick={handleResetToPreset}
            title={`Отличается: ${presetDiff.join(', ')}`}
            className="self-start sm:self-auto sm:ml-auto shrink-0 font-medium text-[var(--color-accent)] hover:underline"
          >
            Вернуть исходный вид
          </button>
        </div>
      )}

      {(() => {
        const filterBarProps = {
          period, comparison, departmentIds, search,
          // Группировки по отделам/филиалам у строк-периодов нет: подытог «отдела»
          // внутри месяца — это уже другой отчёт (в него и ведёт дрилл бакета).
          // Маркетинговые отчёты (by-sources) группируются по отделам/филиалам с 27.10: строки
          // приходят парами «значение × отдел» (splitByTeam), см. bySources.ts.
          grouping: periodMode || clientMode ? undefined : grouping,
          onPeriodChange: handlePeriodChange,
          onComparisonChange: setComparison,
          onDepartmentIdsChange: setDepartmentIds,
          attrFilter: attrOn ? attrFilter : undefined,
          onAttrFilterChange: attrOn ? setAttrFilter : undefined,
          onSearchChange: setSearch,
          onGroupingChange: periodMode || clientMode ? undefined : setGrouping,
          // Сводка логистов: отделы оргструктуры к логистам не относятся (#8126).
          // «Ответы на запросы»: строки — снабженцы/проекты, отделы оргструктуры к ним не применяются.
          // Маркетинг (27.10): фильтр отделов режет сделки по менеджеру сделки.
          showDepartments: !REALIZATION_SLUGS.includes(reportSlug) && !responseMode,
          // Сводка логистов: группа строки = регион; «Регионы» — строки и есть регионы (#8126).
          // «Ответы на запросы»: у снабженцев группа = регион или департамент снабженца (подытоги —
          // срезы панели); у категорий подытогов нет (регион/департамент там — проекта).
          groupingOptions: reportSlug === REGIONS_SLUG || reportSlug === RESPONSE_CATEGORIES_SLUG
            ? [{ value: 'none' as Grouping, label: 'Без групп.' }, { value: 'total' as Grouping, label: 'Итого' }]
            : reportSlug === RESPONSE_SLUG
              ? [{ value: 'none' as Grouping, label: 'Без групп.' }, { value: 'branch' as Grouping, label: 'По региону' }, { value: 'team' as Grouping, label: 'По департаменту' }, { value: 'total' as Grouping, label: 'Итого' }]
            : sourceMode
              ? (['none', 'team', 'branch', 'total', 'src_project', 'src_channel', 'src_kind'] as Grouping[]).map(value => ({ value, label: GROUPING_LABELS[value] }))
            : REALIZATION_SLUGS.includes(reportSlug)
              ? [{ value: 'none' as Grouping, label: 'Без групп.' }, { value: 'team' as Grouping, label: 'По региону' }, { value: 'total' as Grouping, label: 'Итого' }]
              : undefined,
          // «По периодам»: второго диапазона нет — база сравнения построчная
          // (переключатель «Сравнение» в шапке отчёта, PeriodReportControls).
          showComparison: !periodMode && !batchActive,
          sourceDimension: sourceMode ? sourceDimension : undefined,
          onSourceDimensionChange: sourceMode ? setSourceDimension : undefined,
          // Кнопка настройки метрик доступна в обоих режимах (задача 1564: вернуть в
          // «Обычной» — раньше скрывалась вместе с остальными pro-only элементами по
          // п.3а спеки, но состав/подсветку метрик нужно менять и без Pro).
          onOpenMetricPanel: () => setShowMetricPanel(true),
          metricsBadge: metricIds.includes('all_core') ? Object.keys(highlights).length : metricIds.length,
        };

        const reportToolbarProps = {
          dealScope,
          comparisonDisplay,
          hasMixedDisplay,
          onDealScopeChange: setDealScope,
          clientType,
          onClientTypeChange: setClientType,
          onComparisonDisplayChange: (v: ComparisonDisplay) => { setComparisonDisplay(v); setMetricDisplayModes({}); },
          onRefresh: () => { freshNextRef.current = true; void refetch(); },
          isLoading: isFetching,
          viewPrefs,
          onViewPrefsChange: updateViewPrefs,
          numberAlign,
          onNumberAlignChange: setNumberAlign,
          accountType,
          // Тип аккаунта режет сделки по менеджеру — значит имеет смысл там, где
          // строка (или разрез дрилла) менеджерская.
          onAccountTypeChange: reportSlug === 'by-managers' || (periodMode && periodDimension === 'managers')
            ? setAccountType : undefined,
          drilldownGrouped,
          onDrilldownGroupedChange: setDrilldownGrouped,
          colorizeMetrics,
          onColorizeMetricsChange: setColorizeMetrics,
          zebra,
          onZebraChange: setZebra,
          borderMode,
          onBorderModeChange: setBorderMode,
          showProductGroupPicker: true,
          productGroupMode,
          onProductGroupModeChange: setProductGroupMode,
          createdTimeFilter,
          onCreatedTimeFilterChange: setCreatedTimeFilter,
          firstTouchFilter,
          onFirstTouchFilterChange: setFirstTouchFilter,
          batchOn: batchMode.on,
          onBatchOnChange: batchAvailable ? (on: boolean) => changeBatchMode({ ...batchMode, on }) : undefined,
          onSaveReport: () => setShowSaveModal(true),
          onCopyTable: handleCopyTable,
          onExportExcel: handleExportExcel,
          onExportPdf: handleExportPdf,
          onExportPng: handleExportPng,
          basic: !isPro,
          // Задача 2990: «Сохранить» — базовая функция, ReportToolbar её больше не
          // гейтит по basic ни при каких условиях. forceShowSave оставлен только
          // как обратно-совместимый проп (no-op), остальные pro-only элементы
          // тулбара (Настройки отчёта/Сравнение) basic по-прежнему скрывает.
          forceShowSave: isNew,
          onOpenComparison: () => setShowComparison(true),
          comparisonCount: compareIds.length,
          // «Создать группу» в одном ряду с «Настройки отчёта»/«Сравнение»
          // (правка Серёги 31.07); в source-режиме группы не поддерживаются.
          // Кнопка — тумблер режима выбора чекбоксами (31.07 №2).
          // «Фильтр сделок» (задача владельца 07.08) — тем же слотом, рядом со
          // «Сравнением» и «Создать группу», как он и просил. В source-режиме
          // тоже доступен: фильтр режет сделки, а не сущности строк.
          userGroupsSlot: (
            <>
              {/* «Ответы на запросы» и отчёты логистов — не про сделки: «Фильтр сделок»
                  и «Создать группу» там ничего не режут (задача #8126, находка 20). */}
              {!realizationMode && <DealFilterButton value={dealFilters} onChange={setDealFilters} />}
              {!sourceMode && !periodMode && !clientMode && !realizationMode && (
                <CreateGroupButton
                  active={groupSelectMode}
                  onClick={() => (groupSelectMode ? exitGroupSelect() : setGroupSelectMode(true))}
                />
              )}
            </>
          ),
        };

        // Задача 1714 (мобильный тулбар, <768px): владелец прислал скрин — управление
        // отчётом занимало ~75% высоты экрана на телефоне, таблице оставалось 2 строки.
        // На мобиле FilterBar+ReportToolbar (две строки контролов) заменяются ОДНИМ
        // компактным MobileReportBar (период + «Фильтры» с бейджем, остальное — в
        // выдвижной панели) — те же пропсы, тот же state в SalesReportPage, десктоп
        // (≥768px) рендерит прежние FilterBar+ReportToolbar без изменений.
        return isMobile ? (
          <MobileReportBar {...filterBarProps} {...reportToolbarProps} />
        ) : (
          <>
            <FilterBar {...filterBarProps} />
            <ReportToolbar {...reportToolbarProps} />
          </>
        );
      })()}

      {/* Оговорки данных «Реализации» — один баннер над таблицей (#8126, находка 14). */}
      {realizationMode && (() => {
        const text = responseMode
          ? 'По методике Панели снабжения: скорости — в рабочих часах (будни 09–18 МСК), ответ — перевод задачи в «Сделаны». Данные обновляются раз в 15 минут.'
          : 'Заявки и работа логистов по данным 1С, суммы без НДС. Маржа предварительная — методика ещё не согласована. Данные обновляются раз в 5 минут.';
        return (
          <div role="status" className="mx-3 sm:mx-6 mt-2 flex items-start gap-2 rounded-lg border border-[var(--color-accent)]/25 bg-[var(--blue-50)] px-3 py-2 text-[13px] text-[var(--color-text)]">
            <Info size={16} className="mt-px shrink-0 text-[var(--color-accent)]" aria-hidden />
            <span>{text}</span>
          </div>
        );
      })()}

      {/* Режим выборки (ТЗ владельца 28.09): календарный период или последние N
          закрытых сделок каждого менеджера. Крупный переключатель в шапке, потому
          что он меняет смысл всех чисел таблицы разом. */}
      {/* Правка владельца 01.12: переключатель «Период / Последние сделки» занимал целую строку —
          переехал в «Настройки отчёта» → «Выборка». Строка остаётся только когда режим ВКЛЮЧЁН (там
          N сделок и «зомби»), и в Лайт-режиме, где кнопки «Настройки отчёта» нет. */}
      {batchAvailable && (batchMode.on || !isPro) && (
        <BatchModeControl
          meta={data?.meta?.batch}
          value={batchMode}
          onChange={changeBatchMode}
        />
      )}

      {/* Шапка отчёта «По периодам» (задача 09.08): шаг группировки, разрез дрилла
          и база сравнения — три контрола, которых нет у остальных отчётов. */}
      {periodMode && (
        <PeriodReportControls
          unit={periodUnit}
          onUnitChange={setPeriodUnit}
          dimension={periodDimension}
          onDimensionChange={setPeriodDimension}
          compareMode={compareMode}
          onCompareModeChange={setCompareMode}
          bucketCount={data?.meta?.bucketCount}
          unsupportedNames={((data?.unsupported ?? []) as string[]).map((id: string) =>
            (catalogMetrics.find((m: { id: string }) => m.id === id) as Metric | undefined)?.nameRu ?? id)}
        />
      )}

      {/* Плашка активного «Фильтра сделок» (задача 07.08). Фильтр режет весь
          отчёт и живёт в URL/сохранённом отчёте — значит его легко не заметить и
          решить, что упали продажи. Показываем условия словами прямо над
          таблицей, со сбросом в один клик. */}
      {dealFilters.length > 0 && (
        <div className="mx-3 sm:mx-6 mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border px-3 py-2 text-xs"
          style={{
            borderColor: 'color-mix(in srgb, var(--color-accent) 40%, transparent)',
            backgroundColor: 'color-mix(in srgb, var(--color-accent) 8%, transparent)',
          }}>
          <Filter size={13} className="shrink-0 text-[var(--color-accent)]" />
          <span className="font-semibold text-[var(--color-text)]">Отчёт построен не по всем сделкам:</span>
          {/* Чипы с названиями («Источник: Авито»), а не коды; × убирает одно условие (08.12). */}
          <DealFilterChips value={dealFilters} onChange={setDealFilters} className="min-w-0" />
          <button type="button" onClick={() => setDealFilters([])}
            className="tap-target ml-auto shrink-0 font-semibold text-[var(--color-accent)] hover:underline">
            Сбросить всё
          </button>
        </div>
      )}

      {attrOn && <SourceAttrChips value={attrFilter} onChange={setAttrFilter} />}

      {isNew && selectedMetricIds.length === 0 && (
        <div className="mx-6 mt-3 flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3 rounded-lg border border-dashed border-[var(--color-accent)] bg-[var(--color-bg-surface)] px-4 py-3">
          <div className="flex-1 min-w-0">
            <div className="text-sm font-semibold text-[var(--color-text)]">Добавьте метрики</div>
            <div className="text-xs text-[var(--color-text-muted)]">
              Отчёт пока пустой — сейчас видна только колонка «{dimensionColumnLabel}». Выберите показатели через «Метрики» выше.
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowMetricPanel(true)}
            className="tap-target shrink-0 px-3.5 py-1.5 text-xs font-medium rounded-lg bg-[var(--color-accent)] text-[var(--color-text-inverse)] hover:opacity-90 transition-opacity"
          >
            Добавить метрики
          </button>
        </div>
      )}

      {/* Кнопка «Создать группу» переехала в ряд тулбара (userGroupsSlot, правка
          Серёги 31.07) — тут бейджи созданных групп и инлайн-панель режима выбора. */}
      {!sourceMode && groupSelectMode && (
        <GroupSelectPanel
          dimensionKey={userGroupsKey}
          selectedIds={[...groupSelectIds]}
          entityLabel={dimensionType === 'manager' ? 'менеджеров' : 'товарные группы'}
          onCancel={exitGroupSelect}
          onCreated={() => {
            qc.invalidateQueries({ queryKey: ['report-groups', userGroupsKey] });
            exitGroupSelect();
          }}
        />
      )}
      {!sourceMode && (
        <UserGroupsBar dimensionKey={userGroupsKey} groups={userGroups} />
      )}

      <div className="flex-1 overflow-hidden">
        {error ? (
          <ReportError error={error} busy={isFetching} onRetry={() => void refetch()} />
        ) : (
          <ReportTable
            containerRef={tableContainerRef}
            rows={displayRows}
            totals={data?.totals ?? null}
            metrics={orderedMetrics}
            aggregationMetrics={groupingMetrics}
            comparisonDisplay={comparisonDisplay}
            metricDisplayModes={metricDisplayModes}
            comparisonThreshold={comparisonThreshold}
            isLoading={isLoading}
            grouping={viewGrouping}
            searchOpen={searchOpen}
            highlights={effectiveHighlights}
            dimensionLabel={dimensionColumnLabel}
            wrapNames={sourceMode && sourceDimension === 'project'}
            secondColumn={clientMode ? { label: 'Менеджер' } : undefined}
            onRowClick={handleRowClick}
            onCellClick={handleCellClick}
            onMetricChart={handleMetricChart}
            // Режим создания группы чекбоксами (31.07 №2): чекбоксы у реальных
            // строк (не у синтетических __*); занятые — disabled с тултипом.
            rowSelection={groupSelectMode ? {
              checked: groupSelectIds,
              busy: userGroupBusy,
              onToggle: (id: string) => setGroupSelectIds(prev => {
                const next = new Set(prev);
                if (next.has(id)) next.delete(id); else next.add(id);
                return next;
              }),
            } : undefined}
            onSubtitleClick={dimensionType === 'manager' ? handleSubtitleClick : undefined}
            onCreateTask={mainRowTaskOn ? handleCreateTask : undefined}
            teamRowTask={dimensionType === 'manager'}
            // «Обычная» скрывает настройки колонок и drag-перетаскивание (п.3а спеки) —
            // не передаём обработчики вовсе, ReportTable сам не рендерит соответствующий UI.
            // Перемещение (←/→) и удаление метрики (onMetricRemove/MoveLeft/MoveRight) больше
            // не идут через ReportTable — переехали в HighlightEditor вместе с упразднением
            // MetricMenu (правка 09.07), вызываются напрямую оттуда через configuringMetricId.
            onMetricQuickCompareToggle={isPro ? handleMetricQuickCompareToggle : undefined}
            onMetricReorder={isPro ? handleMetricReorder : undefined}
            onMetricConfigure={isPro ? (id) => setConfiguringMetricId(id) : undefined}
            metricDecimalOverrides={metricDecimalOverrides}
            metricBorders={metricBorders}
            metricThresholdOverrides={metricThresholdOverrides}
            accentedMetricIds={accentedMetricIds}
            barMetricIds={barMetricIds}
            heatmapMetricIds={heatmapMetricIds}
            heatmapInvertedIds={heatmapInvertedIds}
            colorizeMetrics={colorizeMetrics}
            zebra={zebra}
            borderMode={borderMode}
            numberAlign={numberAlign}
            pinnedMetricIds={pinnedMetricIds}
            onMetricPinToggle={(id) => setPinnedMetricIds(prev =>
              prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
            )}
            sortBy={sortBy}
            sortDir={sortDir}
            onSortChange={(by, dir) => { setSortBy(by); setSortDir(dir); }}
            metricFilters={metricFilters}
            columnGroups={columnGroups}
            density={viewPrefs.density}
            tableScale={tableScaleMult}
            emptyStateInfo={{
              period,
              search,
              departmentIds,
              totalDepartments,
              onResetFilters: handleResetReportFilters,
            }}
          />
        )}
      </div>

      {chartTarget && (() => {
        const cm = (catalogMetrics.find((x: { id: string }) => x.id === chartTarget.metricId)
          ?? availableMetrics.find((x: { id: string }) => x.id === chartTarget.metricId)) as Metric | undefined;
        if (!cm) return null;
        return (
          <MetricChartModal
            target={chartTarget}
            metric={cm}
            reportSlug={reportSlug}
            period={period}
            comparison={comparison}
            hasComparison={comparisonDisplay !== 'current'}
            filters={{ dealScope, clientType, productGroupMode, departmentIds, createdTimeFilter, firstTouchFilter, dealFilters: reportDealFilters }}
            batch={batchActive ? { size: batchMode.size, useZombies: batchMode.useZombies } : null}
            onClose={closeChartUrl}
          />
        );
      })()}
      {/* Дровер — вне контекста «Разбора метрики» (value=null → «?» мини-отчёта
          без кнопки «Подробнее»): breakdownCtx собран из среза ОСНОВНОГО отчёта,
          а дровер живёт на своих local*-фильтрах/периоде — разбор сверял бы не
          ту ячейку, рядом с которой стояла кнопка (ревью 03.09). */}
      {canAssignTasks && managerTask && (
        <CreateTaskDrawer
          open
          onClose={() => setManagerTask(null)}
          managerIds={managerTask.managerIds}
          metricId={sortBy ?? undefined}
          metricCandidates={orderedMetrics.map((m: { id: string }) => m.id)}
          period={managerTask.period}
          managerOptions={taskManagerOptions}
          productGroupTopic={managerTask.productGroup}
          contextNote={managerTask.contextNote}
        />
      )}
      {rowTaskCaps.rop && productTask && (
        <CreateTaskDrawer open onClose={() => setProductTask(null)} product={productTask} />
      )}
      {clientMode && clientCardParam && /^[1-9]\d*$/.test(clientCardParam) && (
        <ClientCardDrawer contactId={clientCardParam} onClose={() => patchUrl({ client: null })} />
      )}
      {drilldown && (
        <MetricBreakdownContext.Provider value={null}>
        <DrilldownDrawer
          key={`${drilldown.id}:${drilldown.metricId ?? ''}`}
          target={drilldown}
          dimensionType={dimensionType}
          periodDimension={periodMode ? periodDimension : undefined}
          // «По периодам»: цель дрилла — бакет, поэтому в ящик уходит окно САМОГО
          // бакета, а не весь период отчёта. Дальше всё работает существующими
          // движками: мини-отчёт по менеджерам/товарным группам и списки сделок
          // просто считаются за узкое окно. Границы обрезаются периодом отчёта —
          // иначе у неполного крайнего бакета список сделок был бы шире цифры
          // в ячейке (в ячейке — только часть месяца, попавшая в период).
          period={drilldownPeriod ?? period}
          comparison={drilldownComparison ?? comparison}
          dealScope={dealScope}
          clientType={clientType}
          productGroupMode={productGroupMode}
          metricIds={drilldownDuplicate || drilldownMetricIds.length === 0 ? metricIds : drilldownMetricIds}
          departmentIds={departmentIds}
          accountType={accountType}
          dealFields={dealFields}
          dealFilters={reportDealFilters}
          batch={batchActive ? { size: batchMode.size, useZombies: batchMode.useZombies } : null}
          sortBy={sortBy}
          sortDir={sortDir}
          grouped={drilldownGrouped}
          onGroupedChange={setDrilldownGrouped}
          comparisonDisplay={comparisonDisplay}
          metricDisplayModes={metricDisplayModes}
          comparisonThreshold={comparisonThreshold}
          highlights={effectiveHighlights}
          metricDecimalOverrides={metricDecimalOverrides}
          metricBorders={metricBorders}
          metricThresholdOverrides={metricThresholdOverrides}
          accentedMetricIds={accentedMetricIds}
          barMetricIds={barMetricIds}
          heatmapMetricIds={heatmapMetricIds}
          heatmapInvertedIds={heatmapInvertedIds}
          colorizeMetrics={colorizeMetrics}
          zebra={zebra}
          borderMode={borderMode}
          numberAlign={numberAlign}
          pinnedMetricIds={pinnedMetricIds}
          columnGroups={columnGroups}
          density={viewPrefs.density}
          tableScale={tableScaleMult}
          onRowTask={rowTaskCaps.manager || rowTaskCaps.rop ? openRowTask : undefined}
          rowTaskCaps={rowTaskCaps}
          sourceDimension={sourceMode ? sourceDimension : undefined}
          drilldownDimension={sourceMode ? drilldownDimension : undefined}
          onDrilldownDimensionChange={sourceMode ? setDrilldownDimension : undefined}
          toolbarExtras={
            // Тип сделок/клиента/аккаунтов, товарные группы, период и отделы теперь —
            // собственные (независимые от основного отчёта) фильтры дрилл-дауна,
            // см. DrilldownDrawer. Здесь остаются только настройки ОТОБРАЖЕНИЯ,
            // общие с основным отчётом (плотность, шрифт, режим колонок, цвет, зебра).
            <ViewSettings
              prefs={viewPrefs}
              onChange={updateViewPrefs}
              numberAlign={numberAlign}
              onNumberAlignChange={setNumberAlign}
              drilldownGrouped={drilldownGrouped}
              onDrilldownGroupedChange={setDrilldownGrouped}
              colorizeMetrics={colorizeMetrics}
              onColorizeMetricsChange={setColorizeMetrics}
              zebra={zebra}
              onZebraChange={setZebra}
              borderMode={borderMode}
              onBorderModeChange={setBorderMode}
            />
          }
          onClose={closeDrillUrl}
        />
        </MetricBreakdownContext.Provider>
      )}

      {tasksDrill && (
        <SupplyTasksDrill key={`${JSON.stringify(tasksDrill.filter)}|${tasksDrill.metric}`} filter={tasksDrill.filter} metric={tasksDrill.metric}
          name={tasksDrill.name} metricName={tasksDrill.metricName} period={period} onClose={closeDrillUrl} />
      )}

      {callsDrill && (
        <LogistCallsDrill key={`${callsDrill.scope}|${callsDrill.metricId}`} scope={callsDrill.scope} name={callsDrill.name}
          metricId={callsDrill.metricId} metricName={callsDrill.metricName}
          period={period} onClose={closeDrillUrl} />
      )}

      {showComparison && (
        <ComparisonPanel
          rows={data?.rows ?? []}
          metrics={orderedMetrics as Metric[]}
          entityLabel={dimensionColumnLabel}
          selectedIds={compareIds}
          onSelectedIdsChange={setCompareIds}
          metricDecimalOverrides={metricDecimalOverrides}
          onClose={() => setShowComparison(false)}
        />
      )}

      {showMetricPanel && (
        <MetricPanel
          metrics={catalogMetrics.length ? catalogMetrics : availableMetrics}
          selectedIds={selectedMetricIds}
          highlights={highlights}
          onSelectedIdsChange={ids => {
            // Никогда не схлопываем в all_core: эвристика «столько же, сколько пришло с
            // сервера» ложно срабатывала (удалил 1 → добавил 1 → весь выбор заменялся core).
            setMetricIds(ids);
            // Добавления расширяют fetch-набор (рефетч подтянет external/план-метрики);
            // удаления не рефетчат.
            setFetchedMetricIds(prev => {
              const add = ids.filter(id => !prev.includes(id));
              return add.length ? [...prev, ...add] : prev;
            });
          }}
          onHighlightsChange={setHighlights}
          onGlobalHighlight={handleGlobalHighlight}
          onClose={() => setShowMetricPanel(false)}
          onMetricConfigure={(id) => setConfiguringMetricId(id)}
          columnGroups={columnGroups}
          onColumnGroupsChange={setColumnGroups}
          drilldownDuplicate={drilldownDuplicate}
          onDrilldownDuplicateChange={setDrilldownDuplicate}
          drilldownMetricIds={drilldownMetricIds}
          onDrilldownMetricIdsChange={setDrilldownMetricIds}
          dealFields={dealFields}
          onDealFieldsChange={setDealFields}
        />
      )}

      {configuringMetricId && (() => {
        const m = catalogMetrics.find((x: { id: string }) => x.id === configuringMetricId)
          ?? availableMetrics.find((x: { id: string }) => x.id === configuringMetricId);
        // Положение метрики среди колонок отчёта — по тому же массиву (selectedMetricIds),
        // которым оперируют handleMetricMoveLeft/Right (правка 09.07, упразднение MetricMenu):
        // ←/→/«Убрать» переехали из контекстного меню шестерёнки прямо в эту панель.
        const configuringIdx = selectedMetricIds.indexOf(configuringMetricId);
        const configuringIsFirst = configuringIdx <= 0;
        const configuringIsLast = configuringIdx === -1 || configuringIdx === selectedMetricIds.length - 1;
        return (
          <HighlightEditor
            key={configuringMetricId}
            // Док-режим (рядом с панелью метрик) — только на десктопе: на телефоне
            // панель метрик во весь экран, редактор выезжает поверх справа
            anchorLeft={showMetricPanel && !isMobile ? getHighlightDockLeft() : undefined}
            metricName={m?.nameRu ?? configuringMetricId}
            dataType={m?.dataType}
            initial={effectiveHighlights[configuringMetricId] ?? null}
            onSave={handleConfigureHighlightSave}
            onClose={() => setConfiguringMetricId(null)}
            displayMode={metricDisplayModes[configuringMetricId] ?? comparisonDisplay}
            onDisplayModeChange={(mode) => handleMetricDisplayModeChange(configuringMetricId, mode)}
            isPinned={pinnedMetricIds.includes(configuringMetricId)}
            onPinToggle={() => setPinnedMetricIds(prev =>
              prev.includes(configuringMetricId!) ? prev.filter(x => x !== configuringMetricId) : [...prev, configuringMetricId!]
            )}
            isAccented={accentedMetricIds.includes(configuringMetricId)}
            onAccentToggle={() => setAccentedMetricIds(prev =>
              prev.includes(configuringMetricId!) ? prev.filter(x => x !== configuringMetricId) : [...prev, configuringMetricId!]
            )}
            isBar={barMetricIds.includes(configuringMetricId)}
            onBarToggle={() => setBarMetricIds(prev =>
              prev.includes(configuringMetricId!) ? prev.filter(x => x !== configuringMetricId) : [...prev, configuringMetricId!]
            )}
            isHeatmap={isHeatmapEnabled(configuringMetricId, isRelativeDataType(m?.dataType), heatmapMetricIds)}
            onHeatmapToggle={() => setHeatmapMetricIds(prev =>
              toggleHeatmap(configuringMetricId!, isRelativeDataType(m?.dataType), prev)
            )}
            isHeatmapInverted={heatmapInvertedIds.includes(configuringMetricId)}
            onHeatmapInvertToggle={() => setHeatmapInvertedIds(prev =>
              prev.includes(configuringMetricId!) ? prev.filter(x => x !== configuringMetricId) : [...prev, configuringMetricId!]
            )}
            onThresholdsClear={handleThresholdsClear}
            decimalPlaces={metricDecimalOverrides[configuringMetricId] ?? m?.decimalPlaces ?? 2}
            onDecimalPlacesChange={(v) => setMetricDecimalOverrides(prev => ({ ...prev, [configuringMetricId!]: v }))}
            comparisonThreshold={metricThresholdOverrides[configuringMetricId] ?? (m?.dataType === 'percent' ? 10 : 5)}
            onComparisonThresholdChange={(v) => setMetricThresholdOverrides(prev => ({ ...prev, [configuringMetricId!]: v }))}
            isFirst={configuringIsFirst}
            isLast={configuringIsLast}
            onMoveLeft={() => handleMetricMoveLeft(configuringMetricId!)}
            onMoveRight={() => handleMetricMoveRight(configuringMetricId!)}
            onRemove={() => { handleMetricRemove(configuringMetricId!); setConfiguringMetricId(null); }}
            borders={metricBorders[configuringMetricId]}
            onBorderChange={(side, px) => setMetricBorders(prev => {
              const cur = { ...(prev[configuringMetricId!] ?? {}) };
              if (px === null) delete cur[side]; else cur[side] = px;
              const next = { ...prev };
              if (cur.l === undefined && cur.r === undefined) delete next[configuringMetricId!];
              else next[configuringMetricId!] = cur;
              return next;
            })}
            filterState={metricFilters[configuringMetricId]}
            onColorZoneChange={(zone) => handleColorZoneChange(configuringMetricId!, zone)}
            onConditionChange={(cond) => handleConditionChange(configuringMetricId!, cond)}
            onSortByColorToggle={() => handleSortByColorToggle(configuringMetricId!)}
            onFilterReset={() => handleFilterReset(configuringMetricId!)}
          />
        );
      })()}

      {showSaveModal && (
        <SaveReportModal
          reportSlug={reportSlug}
          initialName={title}
          currentReportId={preset?.id ?? null}
          metricIds={selectedMetricIds}
          dealScope={dealScope}
          clientType={clientType}
          // В отчёт пишется выбранная группировка: viewGrouping — лишь то, как её собирает таблица.
          grouping={grouping}
          comparisonDisplay={comparisonDisplay}
          metricDisplayModes={metricDisplayModes}
          comparisonThreshold={comparisonThreshold}
          productGroupMode={productGroupMode}
          departmentIds={departmentIds}
          highlights={highlights}
          pinnedMetricIds={pinnedMetricIds}
          metricDecimalOverrides={metricDecimalOverrides}
          metricBorders={metricBorders}
          metricThresholdOverrides={metricThresholdOverrides}
          accentedMetricIds={accentedMetricIds}
          barMetricIds={barMetricIds}
          heatmapMetricIds={heatmapMetricIds}
          heatmapInvertedIds={heatmapInvertedIds}
          colorizeMetrics={colorizeMetrics}
          zebra={zebra}
          borderMode={borderMode}
          themeAccent={themeAccent}
          numberAlign={numberAlign}
          accountType={accountType}
          drilldownDuplicate={drilldownDuplicate}
          drilldownMetricIds={drilldownMetricIds}
          dealFields={dealFields}
          drilldownGrouped={drilldownGrouped}
          attrDealFilters={attrDealFilters}
          sourceDimension={sourceMode ? sourceDimension : undefined}
          drilldownDimension={sourceMode ? drilldownDimension : undefined}
          periodUnit={periodMode ? periodUnit : undefined}
          periodDimension={periodMode ? periodDimension : undefined}
          compareMode={periodMode ? compareMode : undefined}
          sortBy={sortBy}
          sortDir={sortDir}
          columnGroups={columnGroups}
          currentPeriod={period}
          currentComparison={comparison}
          onSave={handleSaveReport}
          onClose={() => setShowSaveModal(false)}
        />
      )}
    </div>
    </MetricBreakdownProvider>
  );
}

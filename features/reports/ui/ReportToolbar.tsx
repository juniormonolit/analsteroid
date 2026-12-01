'use client';
import { useState } from 'react';
import { RefreshCw, Bookmark, Scale, SlidersHorizontal, X } from 'lucide-react';
import type { DealScope, ClientType, ProductGroupMode, ComparisonDisplay, AccountType, BorderMode, CreatedTimeFilter, FirstTouchFilter } from '@/lib/metrics/types';
import { type ViewPrefs } from './ViewSettings';
import { type FiltersFieldsProps, countActiveFilters } from './FiltersMenu';
import { type ViewSettingsFieldsProps } from './ViewSettings';
import { ReportSettingsPanel } from './ReportSettingsPanel';
import { ExportMenu } from './ExportMenu';

// Экспортируется как ReportToolbarProps (задача 1714, мобильный тулбар) — MobileReportBar
// компонует те же поля через переиспользуемые куски (SettingsPanelButton,
// ComparisonTriggerButton, SaveButton, RefreshButton, ExportMenu) в выдвижной панели,
// без второй копии состояния/типов.
export interface ReportToolbarProps {
  dealScope: DealScope;
  clientType: ClientType;
  comparisonDisplay: ComparisonDisplay;
  hasMixedDisplay?: boolean;
  isLoading: boolean;
  showProductGroupPicker?: boolean;
  productGroupMode?: ProductGroupMode;
  onDealScopeChange: (v: DealScope) => void;
  onClientTypeChange: (v: ClientType) => void;
  onComparisonDisplayChange: (v: ComparisonDisplay) => void;
  onProductGroupModeChange?: (v: ProductGroupMode) => void;
  onRefresh: () => void;
  onSaveReport: () => void;
  // «Скачать» (задача 1706, заменил одиночную «Копировать»): дропдаун из 4 пунктов —
  // копирование в буфер (TSV) + скачивание Excel/PDF/PNG. Опционален как и раньше
  // onCopyTable — если родитель не передал ни одного обработчика, кнопка не рендерится.
  onCopyTable?: () => Promise<void>;
  onExportExcel?: () => Promise<void>;
  onExportPdf?: () => Promise<void>;
  onExportPng?: () => Promise<void>;
  viewPrefs: ViewPrefs;
  onViewPrefsChange: (p: ViewPrefs) => void;
  numberAlign?: 'left' | 'center' | 'right';
  onNumberAlignChange?: (a: 'left' | 'center' | 'right') => void;
  accountType?: AccountType;
  onAccountTypeChange?: (a: AccountType) => void;
  drilldownGrouped?: boolean;
  onDrilldownGroupedChange?: (v: boolean) => void;
  colorizeMetrics?: boolean;
  onColorizeMetricsChange?: (v: boolean) => void;
  // «Зебра» (правка владельца 09.07): лёгкая полосатость чётных строк ReportTable,
  // живёт в объединённой панели «Настройки отчёта» → «Вид».
  zebra?: boolean;
  onZebraChange?: (v: boolean) => void;
  // «Границы» (п.4 правок 09.07): grid/horizontal/none — живёт в той же панели «Вид».
  borderMode?: BorderMode;
  onBorderModeChange?: (v: BorderMode) => void;
  // «Обычная» (п.3а спеки): скрыть попап «Фильтры», «Вид» — остаются «Сохранить»,
  // «Копировать» и «Обновить». ПРАВКА 04.08 (задача 2990): «Сохранить» больше НЕ
  // гейтится Лайт-режимом — сохранение личного варианта отчёта в «Избранное»
  // признано базовой функцией для всех пользователей (РОП/МОП по умолчанию попадают
  // в basic, т.к. effectiveUiMode() в lib/auth/perms.ts даёт «pro» только
  // action.shared_reports.manage-админам — см. WORKLOG). До правки кнопка «Сохранить»
  // у не-новых отчётов в Лайте вообще не рендерилась в DOM.
  basic?: boolean;
  // Точечное исключение из Лайт-гейта на панель настроек (задача 1572, п.5): отчёт,
  // открытый через «Создать отчёт» (isNew), и так уже показывает «Сохранить» (теперь
  // безусловно) — проп оставлен для остальных вызовов ради обратной совместимости,
  // на видимость «Сохранить» больше не влияет.
  forceShowSave?: boolean;
  // Режим «Сравнение» (п. Н2 спеки): открыть правый слайдер со сравнением сущностей
  // отчёта. Про-функция — скрыта в «Обычной» (basic), видна только в «Про» (уточнение
  // Серёги после смока 07.07: по умолчанию решили показывать всегда, но это pro-контрол).
  onOpenComparison?: () => void;
  comparisonCount?: number;
  // Задача 1569: экспериментальные фильтры по нерабочему времени — сессионные, не
  // персистятся в SavedReport (см. FiltersMenu.tsx). Опциональны, как accountType.
  createdTimeFilter?: CreatedTimeFilter;
  onCreatedTimeFilterChange?: (v: CreatedTimeFilter) => void;
  firstTouchFilter?: FirstTouchFilter;
  onFirstTouchFilterChange?: (v: FirstTouchFilter) => void;
  batchOn?: boolean;
  onBatchOnChange?: (v: boolean) => void;
  // Кнопка «Создать группу» (правка Серёги 31.07): живёт в одном ряду с
  // «Настройки отчёта»/«Сравнение», тем же стилем. Передаётся слотом из
  // SalesReportPage (там весь стейт групп), бейджи групп остаются в UserGroupsBar.
  userGroupsSlot?: React.ReactNode;
}
type Props = ReportToolbarProps;

// ── «Настройки отчёта» — кнопка + бейдж + сама панель (ReportSettingsPanel), вынесены
// отдельным компонентом (задача 1714): используются и в десктопной строке ReportToolbar,
// и внутри мобильной панели «Фильтры» (MobileReportBar) — то же локальное состояние
// открытия/закрытия, та же панель, без второй копии. Видимость по Лайт-режиму (`basic`)
// остаётся на вызывающей стороне (`{!basic && <SettingsPanelButton .../>}`), как и раньше.
export function SettingsPanelButton(props: FiltersFieldsProps & ViewSettingsFieldsProps) {
  const [showSettings, setShowSettings] = useState(false);
  const activeFiltersCount = countActiveFilters(props);

  return (
    <>
      <button
        onClick={() => setShowSettings(true)}
        className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-[var(--color-border)] rounded-lg hover:bg-[var(--color-bg-hover)] transition-colors"
      >
        <SlidersHorizontal size={12} />
        Настройки отчёта
        {activeFiltersCount > 0 && (
          <span className="ml-1 px-1.5 py-0.5 bg-[var(--color-accent)] text-[var(--color-text-inverse)] rounded-full text-[10px]">{activeFiltersCount}</span>
        )}
      </button>
      {showSettings && (
        <ReportSettingsPanel {...props} onClose={() => setShowSettings(false)} />
      )}
    </>
  );
}

// ── «Сравнение» — кнопка-триггер, вынесена отдельным компонентом (задача 1714) для
// переиспользования в мобильной панели. Сама панель (ComparisonPanel) остаётся на
// уровне SalesReportPage (её open-состояние там же) — тут только кнопка с бейджем.
export function ComparisonTriggerButton({ onOpenComparison, comparisonCount = 0 }: {
  onOpenComparison: () => void; comparisonCount?: number;
}) {
  return (
    <button
      onClick={onOpenComparison}
      title="Сравнить сущности отчёта по текущим метрикам (как сравнение товаров в интернет-магазине)"
      className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-[var(--color-border)] rounded-lg hover:bg-[var(--color-bg-hover)] transition-colors"
    >
      <Scale size={12} />
      Сравнение
      {comparisonCount > 0 && (
        <span className="px-1.5 py-0.5 bg-[var(--color-accent)] text-[var(--color-text-inverse)] rounded-full text-[10px] leading-none">{comparisonCount}</span>
      )}
    </button>
  );
}

// ── «Сохранить» — вынесена отдельным компонентом (задача 1714) для переиспользования
// в мобильной панели. Панель (SaveReportModal) остаётся на уровне SalesReportPage.
export function SaveButton({ onSaveReport }: { onSaveReport: () => void }) {
  return (
    <button
      onClick={onSaveReport}
      className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-[var(--color-border)] rounded-lg hover:bg-[var(--color-bg-hover)] transition-colors"
    >
      <Bookmark size={12} />
      Сохранить
    </button>
  );
}

// ── «Обновить» — вынесена отдельным компонентом (задача 1714) для переиспользования
// в мобильной панели.
export function RefreshButton({ onRefresh, isLoading }: { onRefresh: () => void; isLoading: boolean }) {
  return (
    <button
      onClick={onRefresh}
      disabled={isLoading}
      className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-[var(--color-border)] rounded-lg hover:bg-[var(--color-bg-hover)] transition-colors disabled:opacity-60"
    >
      <RefreshCw size={12} className={isLoading ? 'animate-spin' : ''} />
      Обновить
    </button>
  );
}

// Активные (не по умолчанию) фильтры — плашками рядом с «Настройками отчёта» (идея Авдейчика 24.09:
// «важные настройки скрыты — например, что это юрлица, должно быть видно, иначе делают неверные выводы»).
// Крестик возвращает фильтр к значению по умолчанию.
function ActiveFilterChips(p: FiltersFieldsProps) {
  const chips: { key: string; label: string; reset: () => void }[] = [];
  if (p.dealScope !== 'all') chips.push({ key: 'scope', label: p.dealScope === 'primary' ? 'Первичные сделки' : 'Повторные сделки', reset: () => p.onDealScopeChange('all') });
  if (p.clientType !== 'all') chips.push({ key: 'client', label: p.clientType === 'b2b' ? 'Только юрлица' : 'Только физлица', reset: () => p.onClientTypeChange('all') });
  if (p.showProductGroupPicker && p.onProductGroupModeChange && p.productGroupMode === 'kc') {
    const f = p.onProductGroupModeChange;
    chips.push({ key: 'pg', label: 'Группы: категория КЦ', reset: () => f('by_max') });
  }
  if (p.onAccountTypeChange && p.accountType && p.accountType !== 'managers') {
    const f = p.onAccountTypeChange;
    chips.push({ key: 'acc', label: p.accountType === 'logists' ? 'Аккаунты: логисты' : 'Аккаунты: все', reset: () => f('managers') });
  }
  if (p.onCreatedTimeFilterChange && p.createdTimeFilter && p.createdTimeFilter !== 'all') {
    const f = p.onCreatedTimeFilterChange;
    const l = { business_hours: 'рабочее время', weekday_after_hours: 'после 18:00', weekend: 'выходные' }[p.createdTimeFilter];
    chips.push({ key: 'ct', label: `Создана: ${l}`, reset: () => f('all') });
  }
  if (p.onFirstTouchFilterChange && p.firstTouchFilter && p.firstTouchFilter !== 'all') {
    const f = p.onFirstTouchFilterChange;
    chips.push({ key: 'ft', label: `Первая обработка: ${p.firstTouchFilter === 'off_hours' ? 'нерабочее' : 'рабочее'}`, reset: () => f('all') });
  }
  if (p.onBatchOnChange && p.batchOn) {
    const f = p.onBatchOnChange;
    chips.push({ key: 'batch', label: 'Выборка: последние сделки', reset: () => f(false) });
  }
  if (!chips.length) return null;
  return (
    <>
      {chips.map(c => (
        <span key={c.key} className="inline-flex items-center gap-1 h-7 pl-2.5 pr-1 rounded-full text-xs font-medium bg-[color-mix(in_srgb,var(--color-accent)_12%,transparent)] text-[var(--color-accent)]">
          {c.label}
          <button onClick={c.reset} title="Сбросить фильтр" aria-label={`Сбросить: ${c.label}`}
            className="tap-target w-5 h-5 flex items-center justify-center rounded-full hover:bg-[color-mix(in_srgb,var(--color-accent)_20%,transparent)]">
            <X size={12} />
          </button>
        </span>
      ))}
    </>
  );
}

export function ReportToolbar({
  dealScope, clientType, comparisonDisplay, hasMixedDisplay,
  isLoading,
  showProductGroupPicker, productGroupMode,
  onDealScopeChange, onClientTypeChange, onComparisonDisplayChange,
  onProductGroupModeChange, onRefresh, onSaveReport, onCopyTable, onExportExcel, onExportPdf, onExportPng,
  viewPrefs, onViewPrefsChange,
  numberAlign, onNumberAlignChange,
  accountType, onAccountTypeChange,
  drilldownGrouped, onDrilldownGroupedChange,
  colorizeMetrics, onColorizeMetricsChange,
  zebra, onZebraChange,
  borderMode, onBorderModeChange,
  basic = false,
  forceShowSave = false,
  onOpenComparison, comparisonCount = 0,
  createdTimeFilter, onCreatedTimeFilterChange, firstTouchFilter, onFirstTouchFilterChange,
  batchOn, onBatchOnChange,
  userGroupsSlot,
}: Props) {
  // Объединённая панель «Настройки отчёта» (правка 09.07) — раньше здесь были две
  // отдельные кнопки-дропдауна («Фильтры» + «Вид»), см. FiltersMenu/ViewSettings.
  // Кнопка+панель, «Сравнение», «Сохранить», «Обновить» вынесены компонентами выше
  // (задача 1714) — здесь только композиция в прежней раскладке, вывод не меняется.
  const settingsProps: FiltersFieldsProps & ViewSettingsFieldsProps = {
    dealScope, onDealScopeChange, clientType, onClientTypeChange,
    productGroupMode, onProductGroupModeChange, showProductGroupPicker,
    prefs: viewPrefs, onChange: onViewPrefsChange,
    numberAlign, onNumberAlignChange,
    comparisonDisplay, hasMixedDisplay, onComparisonDisplayChange,
    accountType, onAccountTypeChange,
    drilldownGrouped, onDrilldownGroupedChange,
    colorizeMetrics, onColorizeMetricsChange,
    zebra, onZebraChange,
    borderMode, onBorderModeChange,
    createdTimeFilter, onCreatedTimeFilterChange, firstTouchFilter, onFirstTouchFilterChange,
    batchOn, onBatchOnChange,
  };

  return (
    <div className="flex items-center gap-2 px-6 py-2 bg-[var(--color-bg-surface)] border-b border-[var(--color-border)] flex-wrap">
      {!basic && <SettingsPanelButton {...settingsProps} />}
      {!basic && <ActiveFilterChips {...settingsProps} />}

      {!basic && onOpenComparison && (
        <ComparisonTriggerButton onOpenComparison={onOpenComparison} comparisonCount={comparisonCount} />
      )}

      {userGroupsSlot}

      {/* Правая группа (правка 09.07): «Сохранить»/«Копировать» переехали вплотную
          к «Обновить» — весь блок прижат вправо через ml-auto на обёртке. */}
      <div className="ml-auto flex items-center gap-2">
        {/* Задача 2990: «Сохранить» — базовая функция, не гейтится Лайт-режимом (basic). */}
        <SaveButton onSaveReport={onSaveReport} />

        {onCopyTable && onExportExcel && onExportPdf && onExportPng && (
          <ExportMenu
            onCopyTable={onCopyTable}
            onExportExcel={onExportExcel}
            onExportPdf={onExportPdf}
            onExportPng={onExportPng}
            disabled={isLoading}
          />
        )}

        <RefreshButton onRefresh={onRefresh} isLoading={isLoading} />
      </div>
    </div>
  );
}

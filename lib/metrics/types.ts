export type MetricType = 'collected' | 'calculated' | 'external';
export type DataType = 'int' | 'decimal' | 'money' | 'percent' | 'months';
export type AggregationFn = 'sum' | 'avg' | 'none';
export type AggFn = 'count_distinct' | 'sum' | 'avg' | 'count_all';
export type MetricSource = 'deals' | 'deal_events';
export type DealScope = 'primary' | 'repeat' | 'all';
export type ClientType = 'all' | 'b2c' | 'b2b';
// src_* — вторая строка группировок маркетинговых отчётов (lib/marketing/sourceAttrs.ts).
export type Grouping = 'none' | 'team' | 'branch' | 'total' | 'src_project' | 'src_channel' | 'src_kind';
export type ProductGroupMode = 'kc' | 'by_max';
export type ComparisonDisplay = 'full' | 'partial' | 'compact' | 'current';
export type AccountType = 'managers' | 'logists' | 'all';
// Задача 1569 (владелец, «побаловаться» — экспериментальная сегментация по
// нерабочему времени, НЕ персистится в SavedReport, см. lib/metrics/offHoursFilters.ts):
// «Создана» — время МСК СОЗДАНИЯ сделки: будни 09:00-18:00 / будни вне этого окна
// (вечер/ночь) / выходные (сб-вс, весь день).
export type CreatedTimeFilter = 'all' | 'business_hours' | 'weekday_after_hours' | 'weekend';
// «Первая обработка» — время ПЕРВОГО события sa.deal_events по сделке относительно
// ближайшего открытия (09:00 МСК буднего дня) от момента создания: off_hours —
// дежурный обработал ДО открытия (то же нерабочее окно), business_hours — обработка
// сдвинулась на/после открытия. Сделки без единого deal_events (история с 03.04.2026)
// под непустым вариантом не попадают ни в одну корзину (честно исключаются).
export type FirstTouchFilter = 'all' | 'off_hours' | 'business_hours';
// Границы таблицы отчёта (п.4 правок 09.07, «Вид» → «Границы»): grid — полная сетка
// (дефолт, горизонтальные + вертикальные между колонками метрик), horizontal — только
// горизонтальные (было единственным поведением до этой правки), none — без границ.
export type BorderMode = 'grid' | 'horizontal' | 'none';

export interface MetricFilter {
  field: string;
  // gt_field: column-vs-column comparison — value is another column name (e.g. lost_at > sold_at)
  op: 'eq' | 'neq' | 'in' | 'not_in' | 'is_null' | 'is_not_null' | 'gt_field' | 'gt_field_or_null';
  value: string | number | string[] | number[];
}

export interface Metric {
  id: string;
  nameRu: string;
  nameShortRu: string | null;
  description?: string | null;
  /** «Как считается» человеческим языком — для «?» у метрики (миграция 179).
      Пусто → UI падает на description. */
  humanDescription?: string | null;
  /** Формула с русскими названиями метрик («X» ÷ «Y» × 100) — считает catalog.ts
      для calculated-метрик; для остальных null (правка владельца 17.08: «добавь в
      вопросик ещё и формулу расчёта»). */
  formulaHuman?: string | null;
  calcOk: boolean;
  fillOk: boolean;
  metricType: MetricType;
  dataType: DataType;
  formula: string | null;
  dependencies: string[];
  decimalPlaces: number;
  aggregationFn: AggregationFn;
  category: string | null;
  sortOrder: number;
  isCore: boolean;
  isActive: boolean;
  isHiddenInUi: boolean;
  isTest: boolean;
  // Constructor fields
  source: MetricSource;
  aggFn: AggFn | null;
  aggField: string | null;
  dateField: string | null;
  filters: MetricFilter[];
  tags: string[];
  isCollectOk: boolean;
  isCalcOk: boolean;
  // Цвет показателя (бейдж заголовка колонки): override по метрике > правило категории
  color?: string | null;
  /** Ручная отметка «Проверено» (миграция 192): когда (ISO) и кем (users.login).
      Ставит/снимает только супер-админ — POST /api/catalog/metrics/[id]/verify.
      Правка ОПРЕДЕЛЕНИЯ метрики (formula, filters, agg_fn, agg_field, date_field,
      metric_type, source) через админский PUT сбрасывает обе в null. */
  verifiedAt?: string | null;
  verifiedBy?: string | null;
}

export interface ReportRow {
  dimensionId: string;
  dimensionName: string;
  dimensionSubtitle?: string;
  /** Полный битрикс-логин (Manager2015) — значение текстовой псевдо-метрики
   *  manager_login («Логин», правка владельца 31.08). Только by-managers. */
  managerLogin?: string;
  /** Стаж «2 года 3 мес» (features/employees/engine/tenure.ts) — подпись рядом с
   *  #логином, правка владельца 19.11. Только by-managers; нет даты начала — нет поля. */
  tenure?: string;
  /** «По клиентам»: ответственный менеджер клиента (ФИО), #11255. */
  responsibleName?: string | null;
  teamId: string | null;
  teamName: string | null;
  branchName?: string | null;
  /** Строка есть только в периоде сравнения (сейчас сделок нет): текущие суммы 0, прошлые — на месте.
   *  Нужна, чтобы сумма строк/отделов совпадала с «Итого · Пред.» (features/reports/engine/compOnlyRows.ts).
   *  Без показа сравнения UI такие строки прячет. */
  compOnly?: boolean;
  metrics: Record<string, number | null>;
}

// Итого-агрегат метрики: тот же состав полей, что и per-row deltas (current/comparison/
// delta/deltaPct) — правка 09.07 (баг «Итого теряет прошлый период в сравнении», см.
// app/api/reports/run/route.ts).
export interface TotalsMetricValue {
  current: number | null;
  comparison: number | null;
  delta: number | null;
  deltaPct: number | null;
}

export interface ReportResult {
  rows: ReportRow[];
  totals: Record<string, TotalsMetricValue> | null;
  meta: {
    period: { from: string; to: string };
    comparisonPeriod: { from: string; to: string };
    cacheHit: boolean;
    durationMs: number;
  };
}

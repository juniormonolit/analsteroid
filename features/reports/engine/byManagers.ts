import { createRowCache } from '@/lib/reports/boundedCache';
import { analyticsDb, systemDb } from '@/lib/db/clients';
import { cached, reportTtl } from '@/lib/cache/redis';
import { loadMetrics } from '@/lib/metrics/catalog';
import { buildCollectedSQL } from '@/lib/metrics/sqlGen';
import { selectBatchDeals, type BatchSelection } from './dealBatches';
import { dimensionWhere, managerIdsWhere, type SourceDimension } from '@/lib/marketing/sources';
import { selectedCollectedIds } from './collectedSelect';
import { fetchStageSnapshot, STAGE_SNAPSHOT_METRIC_IDS, DEALS_IN_WORK_METRIC_IDS } from './stageSnapshot';
import { fetchDealsActivitiesSnapshot } from './dealsActivities';
import { DELA_ZADACHI_METRIC_IDS } from './delaZadachiIds';
import { buildProductGroupFilter, productGroupCacheKey } from './productGroupFilter';
import type { DateRange } from '@/lib/period';
import type { DealScope, ClientType, ReportRow, AccountType, CreatedTimeFilter, FirstTouchFilter } from '@/lib/metrics/types';
import { createdTimeWhere, firstTouchWhere } from '@/lib/metrics/offHoursFilters';
import { buildDealFilterWhere, type DealFilter } from '@/lib/metrics/dealFilters';
import { addDays, startOfDay } from 'date-fns';
import { getEmployeeStartDates } from '@/features/employees/engine/registry';
import { tenureLabel } from '@/features/employees/engine/tenure';
import { orhInSelectionSql } from '@/lib/org/deptSelection';

// ── Funnel metadata ───────────────────────────────────────────────────────
interface FunnelMeta { id: number; isRepeat: boolean }
let _funnels: FunnelMeta[] | null = null;
let _funnelsAt = 0;

async function loadFunnels(): Promise<FunnelMeta[]> {
  if (_funnels && Date.now() - _funnelsAt < 30 * 60 * 1000) return _funnels;
  const res = await analyticsDb().query<{ id: number; is_repeat: boolean }>(
    'SELECT id, is_repeat FROM funnels',
  );
  _funnels = res.rows.map(r => ({ id: r.id, isRepeat: r.is_repeat }));
  _funnelsAt = Date.now();
  return _funnels;
}

// ── Row cache (keyed by period + metrics, NOT pills) ──────────────────────
type FlatRow = Record<string, unknown> & { dimension_id: string; funnel_id: number };

const ROW_TTL = 10 * 60 * 1000; // 10 min
const _rowCache = createRowCache<{ rows: FlatRow[]; at: number }>('mgr', ROW_TTL);

// Снимок «Стадии (сейчас)» (stageSnapshot.ts) НЕ зависит от периода — свой кэш,
// БЕЗ from/toExcl в ключе (иначе current+comparison запросы с разными периодами
// зря дублировали бы один и тот же снимок). TTL короче обычного rowCache — это
// «сейчас», должно обновляться чаще, чем период-зависимые метрики.
const _snapshotCache = new Map<string, { snap: Awaited<ReturnType<typeof fetchStageSnapshot>>; at: number }>();
const SNAPSHOT_TTL = 2 * 60 * 1000; // 2 min

function mkKey(from: string, toExcl: string, metricIds: string[], pgId?: string, srcKey?: string, offhKey?: string): string {
  return `${from}|${toExcl}|${pgId ?? 'all'}|${srcKey ?? 'all'}|${offhKey ?? 'all'}|${[...metricIds].sort().join(',')}`;
}

function mkSnapshotKey(pgId?: string, srcKey?: string, offhKey?: string): string {
  return `${pgId ?? 'all'}|${srcKey ?? 'all'}|${offhKey ?? 'all'}`;
}

// dealScope/clientType match the same funnel_id logic as sqlGen.ts:
//   primary/repeat ← funnels.is_repeat
//   b2c ← funnel_id IN (0, 2); b2b ← funnel_id IN (1, 3)
function computeAllowedFunnels(
  funnels: FunnelMeta[],
  dealScope: DealScope,
  clientType: ClientType,
): Set<number> | null {
  if (dealScope === 'all' && clientType === 'all') return null;
  return new Set<number>(
    funnels
      .filter(f => {
        const scopeOk =
          dealScope === 'all' ||
          (dealScope === 'primary' ? !f.isRepeat : f.isRepeat);
        const clientOk =
          clientType === 'all' ||
          (clientType === 'b2c' ? [0, 2].includes(f.id) : [1, 3].includes(f.id));
        return scopeOk && clientOk;
      })
      .map(f => f.id),
  );
}

// ── Pill filter + aggregation ─────────────────────────────────────────────
// Метрики из scopeIndependentIds (ППП/ППО/ППБ/ПППБ — тег 'scope_independent' в metrics.tags)
// считают "N-ю сделку клиента за всю историю" — они про историю клиента, а не про
// воронку сделки, попавшей в период. Пилюля «Первичные/Повторные» (dealScope) их
// резать не должна (баг: 107→12 на ППП, диагноз Маркуса 09.07); clientType (Б2Б/Б2С)
// по-прежнему применяется, т.к. это ортогональный срез.
function aggregate(
  rows: FlatRow[],
  funnels: FunnelMeta[],
  metricIds: string[],
  dealScope: DealScope,
  clientType: ClientType,
  scopeIndependentIds: Set<string>,
): Map<string, Record<string, number>> {
  const allowed          = computeAllowedFunnels(funnels, dealScope, clientType);
  const allowedScopeIndep = scopeIndependentIds.size > 0
    ? computeAllowedFunnels(funnels, 'all', clientType)
    : null;

  const agg = new Map<string, Record<string, number>>();
  for (const row of rows) {
    const passesNormal     = allowed === null || allowed.has(row.funnel_id);
    const passesScopeIndep = allowedScopeIndep === null || allowedScopeIndep.has(row.funnel_id);
    if (!passesNormal && !passesScopeIndep) continue;

    const dimId = row.dimension_id;
    if (!agg.has(dimId)) agg.set(dimId, Object.fromEntries(metricIds.map(id => [id, 0])));
    const entry = agg.get(dimId)!;
    for (const id of metricIds) {
      const passes = scopeIndependentIds.has(id) ? passesScopeIndep : passesNormal;
      if (!passes) continue;
      const v = row[id];
      if (v !== null && v !== undefined) entry[id] += Number(v);
    }
  }
  return agg;
}

// ── Тип аккаунта (менеджеры / логисты) ─────────────────────────────────────
// Строки отчёта режутся по префиксу Битрикс-логина (manager* / logist*) из employees.
// Вынесено, чтобы «Карта показателей» (features/metric-map) брала ТО ЖЕ население, что
// «Итого» этого отчёта (по умолчанию accountType='managers', см. /api/reports/run).

/** bitrix id → Битрикс-логин в оригинальном регистре (только активные сотрудники). */
export async function loadAccountLogins(): Promise<Map<string, string>> {
  const res = await systemDb().query<{ bitrix_user_id: string; bitrix_login: string | null }>(
    `SELECT bitrix_user_id::text AS bitrix_user_id, bitrix_login FROM employees WHERE is_active = true`,
  );
  return new Map(res.rows.map(r => [r.bitrix_user_id, r.bitrix_login ?? '']));
}

/** Проходит ли строка менеджера фильтр типа аккаунта отчёта. */
export function accountTypeAllows(login: string | undefined, accountType: AccountType): boolean {
  const prefix = accountType === 'managers' ? 'manager' : accountType === 'logists' ? 'logist' : null;
  if (!prefix) return true;
  return (login ?? '').toLowerCase().startsWith(prefix);
}

// ── Public API ────────────────────────────────────────────────────────────
export interface ByManagersOptions {
  period: DateRange;
  /** Считать только эти метрики (id каталога с зависимостями; задача 08.12). Строки — те же,
   *  что без параметра (WHERE по всему каталогу), в metrics — только выбранные collected.
   *  Без параметра — все collected каталога, как раньше (карточки, рейтинг, боты). */
  onlyMetricIds?: string[];
  dealScope?: DealScope;
  clientType?: ClientType;
  departmentIds?: string[];
  accountType?: AccountType; // managers (bitrix_login manager*) / logists (logist*) / all
  productGroupMode?: 'kc' | 'by_max';
  productGroupId?: string; // drilldown: restrict to one product group
  productGroupIds?: string[]; // раздел «Графики» (мультиселект, задача 29.07): пустой/undefined = все группы
  // Маркетинговый дрилл-даун: ограничить сделками одного значения измерения источников
  sourceFilter?: { dimension: SourceDimension; value: string };
  // Задача 1569: экспериментальные фильтры по нерабочему времени (см.
  // lib/metrics/offHoursFilters.ts) — НЕ funnel-based, поэтому баковаются прямо в
  // SQL WHERE (как pgWhere/srcWhere), а не в память вместе с dealScope/clientType.
  createdTimeFilter?: CreatedTimeFilter;
  firstTouchFilter?: FirstTouchFilter;
  /** «Фильтр сделок» (задача 07.08): режет сам набор сделок отчёта. */
  dealFilters?: DealFilter[];
  /**
   * Режим «Последние N закрытых сделок» (ТЗ владельца 28.09, dealBatches.ts).
   * Заменяет период: у КАЖДОГО менеджера берутся последние N его закрытых сделок,
   * метрики считаются по этому набору. period в этом режиме игнорируется (но
   * остаётся в сигнатуре — от него зависят планы/активность, которые в пачках
   * не имеют смысла и в отчёт не попадают).
   */
  batch?: { size: number; useZombies: boolean; batchIndex?: number };
  /** Колбэк с составом выборки — чтобы шапка отчёта могла честно показать, что именно попало в пачки. */
  onBatchMeta?: (meta: BatchSelection) => void;
}

export async function fetchByManagers(opts: ByManagersOptions): Promise<ReportRow[]> {
  const dealScope  = opts.dealScope  ?? 'all';
  const clientType = opts.clientType ?? 'all';
  const deptIds    = opts.departmentIds ?? [];
  const accountType = opts.accountType ?? 'all';
  const pgMode     = opts.productGroupMode ?? 'kc';
  const pgId       = opts.productGroupId;
  const createdTimeFilter = opts.createdTimeFilter ?? 'all';
  const firstTouchFilter  = opts.firstTouchFilter  ?? 'all';

  const fromIso   = opts.period.from.toISOString();
  const toExclIso = addDays(startOfDay(opts.period.to), 1).toISOString();

  // Marketing source filter (drilldown «Бренд → менеджеры» и т.п.)
  // «Филиал» — менеджерское измерение: фильтруем по менеджерам филиала, не по source_id.
  let srcWhere: string | undefined;
  let srcKey: string | undefined;
  if (opts.sourceFilter) {
    // Любой разрез маркетинга: источник, «Филиал»/«Отдел» (менеджеры), «Товарная группа».
    srcWhere = await dimensionWhere(opts.sourceFilter.dimension, opts.sourceFilter.value);
    srcKey = `${opts.sourceFilter.dimension}=${opts.sourceFilter.value}`;
  }

  // Фильтр товарных групп — параметризованный (productGroupFilter.ts). Раньше строился
  // конкатенацией строки в SQL (`d.product_group_id = ${pgId}` / ручное экранирование
  // кавычки для head_group_name) — переведено на bound-параметры $N (задача 29.07,
  // требование безопасности брифа: никакой конкатенации пользовательского ввода в SQL).
  // Один и тот же логический фильтр нужен ДВУМ разным SQL-запросам с разным числом уже
  // занятых позиционных параметров — main collected-запрос ($1/$2 период) и снимок
  // «Стадии (сейчас)» (только $1 CURATED_STAGE_IDS) — поэтому строим ДВА варианта.
  const pgFilterInput = { productGroupMode: pgMode, productGroupId: pgId, productGroupIds: opts.productGroupIds };
  // В режиме пачек первым параметром идёт массив deal_id, а не пара дат — значит у
  // пг-фильтра сдвигается номер первого плейсхолдера (1 занятый вместо 2).
  const pgFilterMain = buildProductGroupFilter(pgFilterInput, opts.batch ? 1 : 2); // после [fromIso, toExclIso] | [dealIds]
  const pgFilterSnap = buildProductGroupFilter(pgFilterInput, 1); // после [CURATED_STAGE_IDS]
  const pgKey = productGroupCacheKey(pgFilterInput);

  // Org hierarchy + dept filter run every request (fast, small tables).
  // ОРГСТРУКТУРА — из sa (analyticsDb), НЕ из YC system: синк Битрикса (ночной +
  // кнопка «Синхронизировать» на странице Оргструктуры) с 13.07 пишет ТОЛЬКО в
  // sa.org_resolved_hierarchy/sa.departments; копия в YC system больше никем не
  // обновляется и разъезжается с реальностью (задача 2065: «Спецназ Монолит» в
  // отчёте показывал 6 человек по устаревшей YC-копии против 3 актуальных).
  // Тот же переезд, что deals/route.ts и marketing/sources.ts сделали 13.07 —
  // этот движок тогда пропустили. employees остаётся в system (не переезжал).
  const [orgRes, deptRes, loginRes, startDates] = await Promise.all([
    analyticsDb().query<{
      bitrix_user_id: string; manager_name: string;
      department_id: string | null; department_name: string | null;
      rop_bitrix_user_id: string | null; short_login: string | null;
      branch: string | null;
    }>(`SELECT manager_bitrix_user_id AS bitrix_user_id,
              manager_name, department_id, department_name, rop_bitrix_user_id,
              short_login, branch
         FROM sa.org_resolved_hierarchy WHERE is_active = true`),
    deptIds.length
      ? analyticsDb().query<{ bitrix_user_id: string }>(
          `SELECT DISTINCT manager_bitrix_user_id::text AS bitrix_user_id
             FROM sa.org_resolved_hierarchy orh
            WHERE ${orhInSelectionSql('orh', '$1')}
              AND orh.is_active = true`,
          [deptIds],
        )
      : Promise.resolve(null),
    // Account-type filter is by the Bitrix login prefix (manager* / logist*), which lives in
    // employees.bitrix_login (NOT in org_resolved_hierarchy, where managers are short_login #NNNN).
    // Грузим ВСЕГДА (а не только при accountType!=='all'): полный логин теперь ещё и
    // выводится колонкой «Логин» (метрика manager_login, правка владельца 31.08).
    loadAccountLogins(),
    // Стаж рядом с #логином (правка владельца 19.11). Сбой источника дат — не повод
    // ронять отчёт: без стажа строки рисуются как раньше.
    getEmployeeStartDates().catch(err => {
      console.warn('[byManagers] даты начала стажа недоступны:', err instanceof Error ? err.message : err);
      return new Map<string, string>();
    }),
  ]);

  const orgMap         = new Map(orgRes.rows.map(r => [r.bitrix_user_id, r]));
  const allowedBitrix  = deptRes ? new Set(deptRes.rows.map(r => r.bitrix_user_id)) : null;
  // Оригинальный регистр (Manager2015) — для колонки «Логин»; префикс-фильтр
  // аккаунтов сравнивает через toLowerCase() сам.
  const loginByBitrix  = loginRes;

  // Metrics
  const allMetrics = await loadMetrics();
  const collected  = allMetrics.filter(m => m.metricType === 'collected' && !m.isTest);
  const selectIds  = selectedCollectedIds(collected, opts.onlyMetricIds);
  const metricIds  = selectIds ? collected.filter(m => selectIds.has(m.id)).map(m => m.id) : collected.map(m => m.id);
  const scopeIndependentIds = new Set(
    collected.filter(m => m.tags.includes('scope_independent')).map(m => m.id),
  );
  // Задача #5589 (диагноз Маркуса): «Дела и задачи» — снимок «сейчас»
  // (dealsActivities.ts), metric_type='external' — НЕ входит в `collected`,
  // поэтому тег scope_independent в metrics.tags сюда не долетел бы; те же 8
  // ID добавлены в scopeIndependentIds вручную (тот же смысл, что у ППП/ППО:
  // снимок не должен зависеть от пилюли Первичные/Повторные).
  for (const id of DELA_ZADACHI_METRIC_IDS) scopeIndependentIds.add(id);

  // Задача 1569: фильтры по нерабочему времени НЕ funnel-based (в отличие от
  // dealScope/clientType ниже) — режут конкретные сделки, значит идут прямо в SQL
  // WHERE (как pgWhere/srcWhere) и обязаны быть частью ключа кэша строк.
  const df = buildDealFilterWhere(opts.dealFilters);
  const offhWhere = [createdTimeWhere('d', createdTimeFilter), firstTouchWhere('d', firstTouchFilter), df.sql]
    .filter(Boolean).join(' AND ');
  const offhKey = `${createdTimeFilter}:${firstTouchFilter}|df:${df.key}`;

  // Общий WHERE для сделок этого разреза (менеджер IS NOT NULL + пг/источник/
  // нерабочее время) — переиспользуется И обычным collected-запросом, И снимком
  // «Стадии (сейчас)» (stageSnapshot.ts), чтобы фильтры отчёта резали оба одинаково.
  // ДВА варианта notNullWhere (main/snap) — у пг-фильтра разные номера плейсхолдеров
  // в каждом из двух SQL (см. комментарий у pgFilterMain/pgFilterSnap выше).
  const notNullPartsMain = ['d.current_manager_id IS NOT NULL'];
  if (pgFilterMain) notNullPartsMain.push(pgFilterMain.sql);
  if (srcWhere) notNullPartsMain.push(srcWhere);
  if (offhWhere) notNullPartsMain.push(offhWhere);
  const dimConfigMain = {
    idExpr:          'd.current_manager_id::text',
    groupBy:         'GROUP BY d.current_manager_id, d.funnel_id',
    notNullWhere:    notNullPartsMain.join(' AND '),
    funnelBreakdown: true as const,
  };

  const notNullPartsSnap = ['d.current_manager_id IS NOT NULL'];
  if (pgFilterSnap) notNullPartsSnap.push(pgFilterSnap.sql);
  if (srcWhere) notNullPartsSnap.push(srcWhere);
  if (offhWhere) notNullPartsSnap.push(offhWhere);
  const dimConfigSnap = { ...dimConfigMain, notNullWhere: notNullPartsSnap.join(' AND ') };

  // Analytics row cache (pills are NOT part of the key; pgKey/srcKey/offhKey ARE — they change the scope)
  // L1: in-memory Map, per-instance, 10 min. L2: Redis, shared across instances/restarts.
  // Режим пачек: население — последние N закрытых сделок каждого менеджера
  // (ТЗ владельца 28.09). Выбор сделок учитывает те же фильтры отчёта, что и
  // основной запрос (srcWhere/offhWhere — самодостаточный SQL с инлайн-литералами),
  // чтобы «последние 100 по ЖБИ» означало именно это.
  let batchSel: BatchSelection | null = null;
  if (opts.batch) {
    const batchExtra = [srcWhere, offhWhere].filter(Boolean).join(' AND ');
    batchSel = await selectBatchDeals({
      size: opts.batch.size,
      useZombies: opts.batch.useZombies,
      batchIndex: opts.batch.batchIndex,
      extraWhere: batchExtra || undefined,
      // Пилюли режут саму пачку: «Первичные» + 100 = сто последних закрытых первичных.
      funnelScope: dealScope === 'primary' ? 'primary' : dealScope === 'repeat' ? 'repeat' : 'all',
      clientType: clientType === 'b2c' ? 'b2c' : clientType === 'b2b' ? 'b2b' : 'all',
    });
    opts.onBatchMeta?.(batchSel);
  }

  const key   = batchSel
    ? mkKey(`batch:${batchSel.size}:${batchSel.useZombies ? 'z' : 'nz'}:${opts.batch?.batchIndex ?? 1}`,
            String(batchSel.dealIds.length), metricIds, pgKey, srcKey, offhKey)
    : mkKey(fromIso, toExclIso, metricIds, pgKey, srcKey, offhKey);
  let   entry = _rowCache.get(key);

  if (!entry || Date.now() - entry.at > ROW_TTL) {
    const rows = await cached(`rpt:mgr:${key}`, batchSel ? 5 * 60 : reportTtl(toExclIso), async () => {
      if (batchSel) {
        if (batchSel.dealIds.length === 0) return [];
        const dimBatch = {
          ...dimConfigMain,
          notNullWhere: `${dimConfigMain.notNullWhere} AND d.deal_id = ANY($1::bigint[])`,
        };
        const sqlB = buildCollectedSQL(collected, dimBatch, true, selectIds ?? undefined);
        if (!sqlB) return [];
        const resB = await analyticsDb().query<FlatRow>(sqlB, [batchSel.dealIds, ...(pgFilterMain?.params ?? [])]);
        return resB.rows;
      }
      const sql = buildCollectedSQL(collected, dimConfigMain, false, selectIds ?? undefined);
      if (!sql) return [];
      const res = await analyticsDb().query<FlatRow>(sql, [fromIso, toExclIso, ...(pgFilterMain?.params ?? [])]);
      return res.rows;
    });
    entry = { rows, at: Date.now() };
    _rowCache.set(key, entry);
  }

  // Снимок «Стадии (сейчас)» (задача 2059) — БЕЗ периода вообще, свой кэш (2 мин,
  // короче обычного rowCache — «сейчас» должно обновляться чаще). current+
  // comparison зовут fetchByManagers с РАЗНЫМ period, но снимок один и тот же —
  // кэш по (pgKey/srcKey/offhKey) экономит второй одинаковый запрос.
  const snapKey   = mkSnapshotKey(pgKey, srcKey, offhKey);
  let   snapEntry = _snapshotCache.get(snapKey);
  if (!snapEntry || Date.now() - snapEntry.at > SNAPSHOT_TTL) {
    const snap = await fetchStageSnapshot(dimConfigSnap, pgFilterSnap?.params ?? []);
    snapEntry = { snap, at: Date.now() };
    _snapshotCache.set(snapKey, snapEntry);
  }
  const { pillRows, workByDim } = snapEntry.snap;

  // «Дела и задачи» (задача #5589) — свой снимок, тот же путь, что pillRows
  // выше: (manager_id, funnel_id)-строки идут в общий aggregate() вместе с
  // collected/stage-snapshot, scopeIndependentIds (см. выше) держит строку
  // менеджера живой даже если ни одна его сделка не проходит пилюлю dealScope.
  const delaZadachiRows = await fetchDealsActivitiesSnapshot();

  // Apply pills in memory — снимочные per-stage метрики идут ЧЕРЕЗ ТУ ЖЕ pill-
  // агрегацию, что и обычные collected (funnel_id — реальное измерение сделки,
  // funnel-пилюля Первичные/Повторные/Все режет их как обычно, БЕЗ scope_independent
  // обхода).
  const funnels     = await loadFunnels();
  const allMetricIds = [...metricIds, ...STAGE_SNAPSHOT_METRIC_IDS, ...DELA_ZADACHI_METRIC_IDS];
  const agg = aggregate(
    [...entry.rows, ...pillRows, ...delaZadachiRows] as FlatRow[],
    funnels, allMetricIds, dealScope, clientType, scopeIndependentIds,
  );

  // Map to ReportRow[]
  return [...agg.entries()]
    .filter(([id]) => !allowedBitrix || allowedBitrix.has(id))
    .filter(([id]) => accountTypeAllows(loginByBitrix.get(id), accountType))
    .map(([id, metrics]) => {
      const org = orgMap.get(id);
      // «Сделок в работе» (перв./повт./все) — троица напрямую из снимка, НЕ через
      // funnel-пилюлю (тот же паттерн, что calls_count/_repeat/_all).
      const work = workByDim.get(id);
      return {
        dimensionId:       id,
        dimensionName:     org?.manager_name ?? `#${id}`,
        dimensionSubtitle: org?.short_login  ?? undefined,
        // Полный битрикс-логин — для псевдо-метрики «Логин» (manager_login):
        // рендерится текстом, в metrics её нет (там только числа).
        managerLogin:      loginByBitrix.get(id) || undefined,
        tenure:            tenureLabel(startDates.get(id) ?? null) ?? undefined,
        teamId:            org?.department_id   ?? null,
        teamName:          org?.department_name ?? null,
        // Правило заказчика: всё, что не Москва и не Краснодар, — СПб. branch в
        // org_resolved_hierarchy заполнен для всех активных; фолбэк — для менеджеров
        // вне активной оргструктуры.
        branchName:        org?.branch ?? 'СПб',
        metrics: {
          ...Object.fromEntries(
            allMetricIds.map(mid => [mid, metrics[mid] !== undefined ? metrics[mid] : null]),
          ),
          [DEALS_IN_WORK_METRIC_IDS[0]]: work ? work.primary : 0,
          [DEALS_IN_WORK_METRIC_IDS[1]]: work ? work.repeat  : 0,
          [DEALS_IN_WORK_METRIC_IDS[2]]: work ? work.all     : 0,
        },
      };
    });
}

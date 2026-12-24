import { createRowCache } from '@/lib/reports/boundedCache';
import { analyticsDb } from '@/lib/db/clients';
import { cached, reportTtl } from '@/lib/cache/redis';
import { loadMetrics } from '@/lib/metrics/catalog';
import { buildCollectedSQL } from '@/lib/metrics/sqlGen';
import { selectedCollectedIds } from './collectedSelect';
import { fetchStageSnapshot, STAGE_SNAPSHOT_METRIC_IDS, DEALS_IN_WORK_METRIC_IDS } from './stageSnapshot';
import { buildProductGroupFilter, productGroupCacheKey } from './productGroupFilter';
import type { DateRange } from '@/lib/period';
import type { DealScope, ClientType, ReportRow, ProductGroupMode, CreatedTimeFilter, FirstTouchFilter } from '@/lib/metrics/types';
import { createdTimeWhere, firstTouchWhere } from '@/lib/metrics/offHoursFilters';
import { buildDealFilterWhere, type DealFilter } from '@/lib/metrics/dealFilters';
import { addDays, startOfDay } from 'date-fns';
import { orhInSelectionSql } from '@/lib/org/deptSelection';
import { loadManagerInfoMap } from '@/lib/marketing/sources';
import { splitProductGroupRowsByTeam, type SplitTeam } from './productGroupTeamSplit';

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

// ── Row cache (keyed by period + metrics + mode, NOT pills) ───────────────
type FlatRow = Record<string, unknown> & { dimension_id: string; funnel_id: number };

const ROW_TTL = 10 * 60 * 1000; // 10 min
const _rowCache = createRowCache<{ rows: FlatRow[]; at: number }>('pg', ROW_TTL);

// Снимок «Стадии (сейчас)» — период-независим, свой кэш (см. byManagers.ts).
const _snapshotCache = new Map<string, { snap: Awaited<ReturnType<typeof fetchStageSnapshot>>; at: number }>();
const SNAPSHOT_TTL = 2 * 60 * 1000; // 2 min

function mkKey(from: string, toExcl: string, metricIds: string[], mode: string, managerId?: string, deptKey?: string, managerIdsKey?: string, offhKey?: string): string {
  return `${from}|${toExcl}|${mode}|${managerId ?? 'all'}|${deptKey ?? 'all'}|${managerIdsKey ?? 'all'}|${offhKey ?? 'all'}|${[...metricIds].sort().join(',')}`;
}

function mkSnapshotKey(mode: string, managerId?: string, deptKey?: string, managerIdsKey?: string, offhKey?: string): string {
  return `${mode}|${managerId ?? 'all'}|${deptKey ?? 'all'}|${managerIdsKey ?? 'all'}|${offhKey ?? 'all'}`;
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
// резать не должна (тот же баг, что в byManagers.ts, диагноз Маркуса 09.07);
// clientType (Б2Б/Б2С) по-прежнему применяется, т.к. это ортогональный срез.
function aggregate(
  rows: FlatRow[],
  funnels: FunnelMeta[],
  metricIds: string[],
  dealScope: DealScope,
  clientType: ClientType,
  scopeIndependentIds: Set<string>,
): Map<string, { name: string; metrics: Record<string, number> }> {
  const allowed          = computeAllowedFunnels(funnels, dealScope, clientType);
  const allowedScopeIndep = scopeIndependentIds.size > 0
    ? computeAllowedFunnels(funnels, 'all', clientType)
    : null;

  const agg = new Map<string, { name: string; metrics: Record<string, number> }>();
  for (const row of rows) {
    const passesNormal     = allowed === null || allowed.has(row.funnel_id);
    const passesScopeIndep = allowedScopeIndep === null || allowedScopeIndep.has(row.funnel_id);
    if (!passesNormal && !passesScopeIndep) continue;

    const dimId   = row.dimension_id as string;
    const dimName = (row.dimension_name as string | undefined) ?? dimId;
    if (!agg.has(dimId)) {
      agg.set(dimId, { name: dimName, metrics: Object.fromEntries(metricIds.map(id => [id, 0])) });
    }
    const entry = agg.get(dimId)!;
    for (const id of metricIds) {
      const passes = scopeIndependentIds.has(id) ? passesScopeIndep : passesNormal;
      if (!passes) continue;
      const v = row[id];
      if (v !== null && v !== undefined) entry.metrics[id] += Number(v);
    }
  }
  return agg;
}

// ── Public API ────────────────────────────────────────────────────────────
export interface ByProductGroupsOptions {
  period: DateRange;
  /** Считать только эти метрики (id каталога с зависимостями; задача 08.12). Строки — те же,
   *  что без параметра (WHERE по всему каталогу), в metrics — только выбранные collected.
   *  Без параметра — все collected каталога, как раньше (карточки, рейтинг, боты). */
  onlyMetricIds?: string[];
  dealScope?: DealScope;
  clientType?: ClientType;
  productGroupMode?: ProductGroupMode;
  productGroupIds?: string[]; // раздел «Графики» (мультиселект, задача 29.07): пустой/undefined = все группы
  managerId?: string;      // drilldown: restrict to one manager's deals
  managerIds?: string[];   // roster aggregate: restrict to a set of managers in ONE query (avoids N+1 per-manager calls — см. хотфикс "Дирекция" 500, задача department-card)
  departmentIds?: string[]; // filter to deals by managers in selected departments
  // Задача 1569: экспериментальные фильтры по нерабочему времени (см.
  // lib/metrics/offHoursFilters.ts) — не funnel-based, идут прямо в SQL WHERE.
  createdTimeFilter?: CreatedTimeFilter;
  firstTouchFilter?: FirstTouchFilter;
  /** «Фильтр сделок» (задача 07.08): режет сам набор сделок отчёта. */
  dealFilters?: DealFilter[];
  /**
   * Группировка «По отделу / По филиалу» (баг 22.12: всё схлопывалось в «Без отдела» / «СПб»):
   * строка — пара «товарная группа × отдел менеджера сделки», id `${группа}@@${uuid отдела}`
   * (схема splitByTeam из bySources.ts), с teamId/teamName/branchName — дальше клиент
   * группирует её обычным applyClientGrouping. Менеджер вне активной оргструктуры —
   * отдел '__no_team__' («Без отдела»).
   */
  splitByTeam?: boolean;
}

export async function fetchByProductGroups(opts: ByProductGroupsOptions): Promise<ReportRow[]> {
  const dealScope  = opts.dealScope  ?? 'all';
  const clientType = opts.clientType ?? 'all';
  const mode       = opts.productGroupMode ?? 'kc';
  const deptIds    = opts.departmentIds ?? [];
  const createdTimeFilter = opts.createdTimeFilter ?? 'all';
  const firstTouchFilter  = opts.firstTouchFilter  ?? 'all';
  // managerId / deptIds come from the request — validate numeric IDs before inlining into SQL.
  const managerId  = opts.managerId && /^\d+$/.test(opts.managerId) ? opts.managerId : undefined;
  const managerIds = (opts.managerIds ?? []).filter(id => /^\d+$/.test(id));
  const managerIdsKey = managerIds.length ? [...managerIds].sort().join(',') : undefined;
  const split = opts.splitByTeam === true;

  const fromIso   = opts.period.from.toISOString();
  const toExclIso = addDays(startOfDay(opts.period.to), 1).toISOString();

  // Resolve department filter → allowed manager IDs (then inline into SQL)
  let deptManagerWhere: string | undefined;
  const deptKey = deptIds.length ? [...deptIds].sort().join(',') : undefined;
  if (deptIds.length > 0) {
    // Оргструктура — из sa, НЕ из YC system (синк Битрикса с 13.07 пишет только
    // в sa; YC-копия протухла — задача 2065, тот же фикс, что в byManagers.ts).
    const res = await analyticsDb().query<{ bitrix_user_id: string }>(
      `SELECT DISTINCT manager_bitrix_user_id::text AS bitrix_user_id
         FROM sa.org_resolved_hierarchy orh
        WHERE ${orhInSelectionSql('orh', '$1')}
          AND orh.is_active = true`,
      [deptIds],
    );
    const ids = res.rows.map(r => r.bitrix_user_id).filter(id => /^\d+$/.test(id));
    // If dept has no managers, return nothing rather than ignoring the filter
    deptManagerWhere = ids.length > 0 ? `d.current_manager_id IN (${ids.join(',')})` : '1=0';
  }

  // Combine WHERE conditions (managerId for drilldown, deptManagerWhere for dept filter)
  const whereParts: string[] = [];
  if (managerId) {
    // Аудит 29.09 (#8256, D2): managerId приходит из тела запроса — только число.
    if (!/^\d{1,18}$/.test(String(managerId))) throw new Error('managerId: ожидается числовой ID');
    whereParts.push(`d.current_manager_id = ${managerId}`);
  }
  if (managerIds.length > 0) whereParts.push(`d.current_manager_id IN (${managerIds.join(',')})`);
  if (deptManagerWhere) whereParts.push(deptManagerWhere);
  // Задача 1569: фильтры по нерабочему времени — не funnel-based, идут в WHERE
  // (как managerId/deptManagerWhere), а не в постфактум-фильтр по funnel_id ниже.
  // Тем же путём идёт «Фильтр сделок» (задача 07.08): он тоже режет конкретные
  // сделки, а не воронки, поэтому обязан быть и в WHERE, и в ключе кэша строк.
  const df = buildDealFilterWhere(opts.dealFilters);
  const offhWhereStr = [createdTimeWhere('d', createdTimeFilter), firstTouchWhere('d', firstTouchFilter), df.sql]
    .filter(Boolean).join(' AND ');
  if (offhWhereStr) whereParts.push(offhWhereStr);
  const offhKey = `${createdTimeFilter}:${firstTouchFilter}|df:${df.key}`;

  // Фильтр товарных групп (мультиселект раздела «Графики», задача 29.07) —
  // параметризованный (см. productGroupFilter.ts). Здесь этот отчёт УЖЕ группирует
  // строки ПО товарной группе — фильтр сужает набор показанных групп, та же
  // семантика, что и у byManagers.ts. Два варианта (main/snap) — разные номера
  // плейсхолдеров в двух разных SQL (см. комментарий в byManagers.ts).
  const pgFilterInput = { productGroupMode: mode, productGroupIds: opts.productGroupIds };
  const pgFilterMain = buildProductGroupFilter(pgFilterInput, 2); // после [fromIso, toExclIso]
  const pgFilterSnap = buildProductGroupFilter(pgFilterInput, 1); // после [CURATED_STAGE_IDS]
  const pgKey = productGroupCacheKey(pgFilterInput);

  const whereMainParts = pgFilterMain ? [...whereParts, pgFilterMain.sql] : whereParts;
  const whereSnapParts = pgFilterSnap ? [...whereParts, pgFilterSnap.sql] : whereParts;
  const notNullWhereMain = whereMainParts.length > 0 ? whereMainParts.join(' AND ') : undefined;
  const notNullWhereSnap = whereSnapParts.length > 0 ? whereSnapParts.join(' AND ') : undefined;

  const allMetrics = await loadMetrics();
  const collected  = allMetrics.filter(m => m.metricType === 'collected' && !m.isTest);
  const selectIds  = selectedCollectedIds(collected, opts.onlyMetricIds);
  const metricIds  = selectIds ? collected.filter(m => selectIds.has(m.id)).map(m => m.id) : collected.map(m => m.id);
  const scopeIndependentIds = new Set(
    collected.filter(m => m.tags.includes('scope_independent')).map(m => m.id),
  );

  const dimBase = mode === 'by_max'
    ? {
        idExpr:          `COALESCE(d.head_group_name, 'Без группы')`,
        nameExpr:        `COALESCE(d.head_group_name, 'Без группы')`,
        groupBy:         'GROUP BY d.head_group_name, d.funnel_id',
        funnelBreakdown: true as const,
      }
    : {
        idExpr:          `COALESCE(d.product_group_id::text, '__none__')`,
        nameExpr:        `COALESCE(pg.name, 'Без группы')`,
        extraJoins:      'LEFT JOIN product_groups pg ON pg.id = d.product_group_id',
        groupBy:         'GROUP BY d.product_group_id, pg.name, d.funnel_id',
        funnelBreakdown: true as const,
      };
  // splitByTeam: сырой id — «группа|менеджер» (тот же приём, что dimForGroupBy в bySources.ts),
  // ниже он сворачивается в «группа@@отдел». Снимок стадий группирует по idExpr — разбивка и там.
  const dimSplit = split
    ? {
        ...dimBase,
        idExpr:  `${dimBase.idExpr} || '|' || COALESCE(d.current_manager_id::text, '__null__')`,
        groupBy: dimBase.groupBy.replace(/, d\.funnel_id$/, ', d.current_manager_id, d.funnel_id'),
      }
    : dimBase;
  const dimMain = { ...dimSplit, notNullWhere: notNullWhereMain };
  const dimSnap = { ...dimSplit, notNullWhere: notNullWhereSnap };

  // Analytics row cache (pills NOT in key; mode+pgKey+managerId+deptKey+offhKey ARE — they change the scope)
  const key   = mkKey(fromIso, toExclIso, metricIds, pgKey, managerId, deptKey, managerIdsKey, offhKey) + (split ? '|split' : '');
  let   entry = _rowCache.get(key);

  if (!entry || Date.now() - entry.at > ROW_TTL) {
    const rows = await cached(`rpt:pg:${key}`, reportTtl(toExclIso), async () => {
      const sql = buildCollectedSQL(collected, dimMain, false, selectIds ?? undefined);
      if (!sql) return [];
      const res = await analyticsDb().query<FlatRow>(sql, [fromIso, toExclIso, ...(pgFilterMain?.params ?? [])]);
      return res.rows;
    });
    entry = { rows, at: Date.now() };
    _rowCache.set(key, entry);
  }

  // Снимок «Стадии (сейчас)» (задача 2059) — БЕЗ периода, свой кэш (см. byManagers.ts).
  const snapKey   = mkSnapshotKey(pgKey, managerId, deptKey, managerIdsKey, offhKey) + (split ? '|split' : '');
  let   snapEntry = _snapshotCache.get(snapKey);
  if (!snapEntry || Date.now() - snapEntry.at > SNAPSHOT_TTL) {
    const snap = await fetchStageSnapshot(dimSnap, pgFilterSnap?.params ?? []);
    snapEntry = { snap, at: Date.now() };
    _snapshotCache.set(snapKey, snapEntry);
  }
  const { pillRows, workByDim } = snapEntry.snap;

  // Apply pills in memory
  const funnels      = await loadFunnels();
  const allMetricIds = [...metricIds, ...STAGE_SNAPSHOT_METRIC_IDS];
  const flat = [...entry.rows, ...pillRows] as FlatRow[];

  // splitByTeam: «группа|менеджер» → «группа@@отдел» (метрики и «Сделок в работе» — одной логикой).
  let rowsForAgg = flat;
  let work = workByDim;
  let teamById = new Map<string, SplitTeam>();
  if (split) ({ rows: rowsForAgg, work, teamById } = splitProductGroupRowsByTeam(flat, workByDim, await loadManagerInfoMap()));

  const agg = aggregate(rowsForAgg, funnels, allMetricIds, dealScope, clientType, scopeIndependentIds);

  return [...agg.entries()].map(([id, { name, metrics }]) => {
    const w = work.get(id);
    const team = split ? teamById.get(id) ?? null : null;
    return {
      dimensionId:   id,
      dimensionName: name,
      teamId:        team?.id ?? null,
      teamName:      team?.name ?? null,
      ...(team ? { branchName: team.branch } : {}),
      metrics: {
        ...Object.fromEntries(
          allMetricIds.map(mid => [mid, metrics[mid] !== undefined ? metrics[mid] : null]),
        ),
        [DEALS_IN_WORK_METRIC_IDS[0]]: w ? w.primary : 0,
        [DEALS_IN_WORK_METRIC_IDS[1]]: w ? w.repeat  : 0,
        [DEALS_IN_WORK_METRIC_IDS[2]]: w ? w.all     : 0,
      },
    };
  });
}

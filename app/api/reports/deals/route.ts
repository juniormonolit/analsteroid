import { dealClientNames } from '@/lib/reports/dealClientNames';
import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { getCallControlManagedDepts } from '@/lib/org/callControlScope';
import { analyticsDb, systemDb } from '@/lib/db/clients';
import { loadMetrics } from '@/lib/metrics/catalog';
import { resolveFilterClause, dateFieldExpr, dateFieldScope } from '@/lib/metrics/sqlGen';
import { dimensionWhere, resolveBranchManagerIds, managerIdsWhere, loadManagerInfoMap, loadSourceMap, sourceLabel, type SourceDimension } from '@/lib/marketing/sources';
import { STAGE_SNAPSHOT_GROUPS, DEALS_IN_WORK_METRIC_IDS } from '@/features/reports/engine/stageSnapshot';
import { STAGE_ENTERED_GROUP_KEYS, stageEnteredMetricIds } from '@/features/reports/engine/stageEntered';
import { DRILL_RULES, NO_DEAL_LIST_METRIC_IDS } from '@/features/reports/engine/drillRules';
import type { Metric } from '@/lib/metrics/types';
import { buildDealFilterWhere, validateDealFilters, type DealFilter } from '@/lib/metrics/dealFilters';
import { addDays, startOfDay } from 'date-fns';
import { selectBatchDeals } from '@/features/reports/engine/dealBatches';
import { getSessionScope, scopeDeptIdsBitrix, canSeeManager } from '@/lib/org/sessionScope';
import { SERVICE_HEAD_GROUP_IDS } from '@/lib/metrics/serviceGroups';
import { nextActivityAtSql } from '@/lib/reports/nextActivity';
import { isKcGoodsMetric, kcGoodsDrillBaseMetricId } from '@/lib/reports/kcGoods';
import { fetchKcGoodsMarks } from '@/lib/reports/kcGoodsMarks';
import {
  PRODUCT_STATUSES, DEAL_PRODUCTS_ARR, productKeySql, productStatusStageWhere,
  type ProductStatus, type ProductDetailResponse,
} from '@/features/reports/engine/productDetail';

// «Вошло в стадию: …» (метрики 107) — metricId → {stage_id группы, воронка}.
// Дрилл обязан повторять семантику ячейки (stageEntered.ts): сделки, ВПЕРВЫЕ
// (MIN(event_at) по всей истории) вошедшие в стадию группы В ПЕРИОДЕ. До этой
// ветки такие метрики падали в дефолтное окно «любая дата стадии в периоде» —
// жалоба владельца 02.09 со сделкой #246216: вошла в «Созвонился и озвучил»
// 24.08, а в дрилле периода 01.09 оказалась из-за sold_at 01.09.
const STAGE_ENTERED_DRILL: Map<string, { stageIds: string[]; funnel: 'primary' | 'repeat' | 'all' }> = new Map(
  STAGE_ENTERED_GROUP_KEYS.flatMap(grp => {
    const ids = stageEnteredMetricIds(grp);
    const stageIds = STAGE_SNAPSHOT_GROUPS[grp].stageIds;
    return [
      [ids.primary, { stageIds, funnel: 'primary' as const }],
      [ids.repeat, { stageIds, funnel: 'repeat' as const }],
      [ids.all, { stageIds, funnel: 'all' as const }],
    ] as [string, { stageIds: string[]; funnel: 'primary' | 'repeat' | 'all' }][];
  }),
);

// Снимок «Стадии (сейчас)» (задача 2059) — metricId → stage_id этой группы.
// Драйв-даун этих метрик игнорирует период (см. stageSnapshot.ts: снимок текущего
// stage_id, а не «сделки, созданные/проданные в периоде»).
const STAGE_NOW_STAGE_IDS = new Map(
  Object.values(STAGE_SNAPSHOT_GROUPS).map(g => [g.metricId, g.stageIds]),
);

// Resolve a calculated metric's formula to the set of "collected" metrics whose deals should
// appear in the drill-down list — every metric that actually contributes real, distinct deals
// to what the user clicked on.
//
// Rule (derived purely from the formula text — no catalog/DB change needed):
//   - RATIO formulas (`numerator / denominator [* 100]`): the denominator is a comparison base
//     (plan target, wider population…), never itself a "these deals" list — only the NUMERATOR's
//     deals belong in the drill-down. Covers plain CR/%/avg metrics (denominator dropped).
//   - The numerator (or, when there's no division at all, the WHOLE formula — e.g.
//     `all_sales_amount = [primary_sales_amount] + [repeat_sales_amount]`) may itself be a sum of
//     ≥2 disjoint metric refs (`[a] + [b] + …`, parens allowed). Every such leg contributes
//     non-overlapping deals, so ALL legs must be resolved and UNION'd (OR'd) in the SQL — taking
//     only the first (the old "first dependency = numerator" heuristic) silently drops the rest.
//     That was bug #2340 (`all_sales_amount`) and #2346 (`plan_execution_pct`,
//     `cr_sale_to_shipment` — composite numerator INSIDE a ratio, same root cause).
//   - A leg can itself be `calculated` with the same additive/ratio shape (e.g. a numerator that
//     is itself `[a]+[b]`) — resolved RECURSIVELY until every leg bottoms out at a `collected`
//     metric, so nested composites are fully expanded, not just one level.
//   - Anything that doesn't match this additive/ratio shape (other operators, or nothing usable
//     extracted) falls back to the legacy "walk `dependencies` in catalog order, take the first
//     metric that resolves" — unchanged behavior for metrics this rule doesn't apply to
//     (e.g. `external` plan-vs-actual metrics with no deal-level numerator at all).

// Index of the first top-level `/` (i.e. outside any parens) — the ratio's numerator/denominator
// split point. -1 if the formula has no top-level division (pure-sum formulas like
// `all_sales_amount`).
function topLevelDivideIndex(formula: string): number {
  let depth = 0;
  for (let i = 0; i < formula.length; i++) {
    const c = formula[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === '/' && depth === 0) return i;
  }
  return -1;
}

// True if `segment` consists ONLY of `[metric_id]` refs combined with `+` and parens — no other
// operators (division, multiplication, subtraction, literals). This is the safety guard: only
// shapes this narrow are treated as "sum of legs", so anything more exotic falls back untouched.
function isAdditiveRefsOnly(segment: string): boolean {
  const stripped = segment.replace(/\[[\w.-]+\]/g, '');
  return /\[[\w.-]+\]/.test(segment) && /^[\s()+]*$/.test(stripped);
}

function extractRefs(segment: string): string[] {
  return [...segment.matchAll(/\[([\w.-]+)\]/g)].map(m => m[1]);
}

function resolveDrilldownLegs(id: string, all: Metric[], depth = 0): Metric[] {
  if (depth > 5) return [];
  const m = all.find(x => x.id === id);
  if (!m) return [];
  if (m.metricType === 'collected') return [m];
  if (m.metricType === 'calculated' && m.formula) {
    const divIdx = topLevelDivideIndex(m.formula);
    const numerator = divIdx === -1 ? m.formula : m.formula.slice(0, divIdx);
    if (isAdditiveRefsOnly(numerator)) {
      const legs = extractRefs(numerator).flatMap(refId => resolveDrilldownLegs(refId, all, depth + 1));
      if (legs.length) return legs;
    }
    // Fallback: legacy "first dependency that resolves" walk — for formulas that don't match the
    // additive/ratio shape above (unaffected by this rule).
    for (const dep of m.dependencies) {
      const r = resolveDrilldownLegs(dep, all, depth + 1);
      if (r.length) return r;
    }
  }
  return [];
}

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const sp = req.nextUrl.searchParams;
  const managerId      = sp.get('managerId');
  // Мульти-версии для дрилл-дауна пользовательских групп (задача 2653, этап 2):
  // объединение сделок всех участников; композиция фильтров как у одиночных.
  const managerIds     = (sp.get('managerIds') ?? '').split(',').map(x => x.trim()).filter(x => /^\d+$/.test(x));
  const productGroups  = (sp.get('productGroups') ?? '').split(',').map(x => x.trim()).filter(Boolean);
  const productGroup   = sp.get('productGroup');    // group name (by_max) or id (kc)
  const pgMode         = sp.get('productGroupMode') ?? 'by_max';
  const from           = sp.get('from');
  const to             = sp.get('to');
  const scope          = sp.get('scope') ?? 'primary';
  const metricFilter   = sp.get('metricFilter') ?? '';
  const sourceDim      = sp.get('sourceDim') as SourceDimension | null; // marketing dimension
  const sourceVal      = sp.get('sourceVal');                           // its value
  const teamId         = sp.get('teamId');          // drilldown подытога отдела
  // Отчёт «По клиентам» (задача 10.08): сделки одного клиента (contact_id).
  const contactId      = sp.get('contactId');
  // Карточка заказчика-юрлица (задача 17.08, раздел «Сделки»): clientKey k<company_id>.
  const companyId      = sp.get('companyId');
  const all            = sp.get('all') === '1';     // drilldown строки «Итого» — весь срез
  const departmentIds  = (sp.get('departmentIds') ?? '').split(',').filter(Boolean);
  const accountType    = sp.get('accountType');     // managers | logists (фильтр отчёта)
  // «Фильтр сделок» отчёта (задача 07.08) — дрилл-даун ОБЯЗАН резать тем же
  // условием, что агрегат. Живой баг с прода: в отчёте у Ворониной 9 сделок с
  // фильтром «чек > 50 000 + утеплитель», а по клику открывались все 17 —
  // список ходит в этот роут, а фильтр туда не доезжал. Разбор тот же
  // (buildDealFilterWhere), поэтому разъехаться уже не может.
  const dealFiltersRaw = sp.get('dealFilters');
  // Режим «Последние N закрытых сделок» (ТЗ владельца 28.09): список обязан показывать
  // ТЕ ЖЕ сделки, из которых сложилась ячейка, — то есть пачку, а не период. Рамки дат
  // у метрик в этом режиме снимаются (как в sqlGen), население задаёт список deal_id.
  const batchSizeRaw = Number(sp.get('batchSize'));
  const batchOn = Number.isFinite(batchSizeRaw) && batchSizeRaw >= 5;
  const batchSize = batchOn ? Math.min(5000, Math.round(batchSizeRaw)) : 0;
  const batchZombies = sp.get('batchZombies') === '1';

  if ((!managerId && !managerIds.length && !productGroup && !productGroups.length && !sourceDim && !teamId && !contactId && !companyId && !all) || !from || !to) {
    return NextResponse.json({ error: 'managerId, productGroup, sourceDim+sourceVal, teamId, contactId or all=1, plus from/to required' }, { status: 400 });
  }

  let dealFilters: DealFilter[] = [];
  if (dealFiltersRaw) {
    try {
      const parsed = JSON.parse(dealFiltersRaw);
      if (Array.isArray(parsed)) dealFilters = parsed as DealFilter[];
    } catch { /* битый параметр в ссылке — не роняем дрилл-даун, см. ниже */ }
    const err = validateDealFilters(dealFilters);
    // Невалидный фильтр — 400, а НЕ «показать все сделки»: молча отдать полный
    // список вместо отфильтрованного здесь особенно вредно, человек как раз
    // проверяет, из чего сложилось число в ячейке.
    if (err) return NextResponse.json({ error: err }, { status: 400 });
  }
  const dealFilterSql = buildDealFilterWhere(dealFilters).sql;
  const dealFilterWhere = dealFilterSql ? `AND ${dealFilterSql}` : '';

  const fromDate = new Date(from);
  const toExcl   = addDays(startOfDay(new Date(to)), 1);

  // ── Scope filter ──────────────────────────────────────────────────────────
  const funnelFilter =
    scope === 'all'     ? '' :
    scope === 'primary' ? `AND d.funnel_id IN (SELECT id FROM funnels WHERE is_repeat = false)`
                        : `AND d.funnel_id IN (SELECT id FROM funnels WHERE is_repeat = true)`;

  // ── Client-type filter (b2c = funnels 0,2; b2b = 1,3 — same as sqlGen) ────
  const clientType = sp.get('clientType') ?? 'all';
  const clientFilter =
    clientType === 'b2c' ? 'AND d.funnel_id IN (0, 2)' :
    clientType === 'b2b' ? 'AND d.funnel_id IN (1, 3)' : '';

  // Атрибуция менеджера для списка (переопределяется ветками ниже): шаблоны
  // условий с `%P%` под позиционный параметр. Дефолт — текущий владелец сделки.
  let mgrOneTpl = 'd.current_manager_id = %P%';
  let mgrManyTpl = 'd.current_manager_id = ANY(%P%::int[])';

  // ── Metric filter (generic, from the metrics catalog) ────────────────────
  // Default window: a deal is in scope if ANY of its stage dates falls in the period.
  // В режиме пачек население целиком задаёт список deal_id (добавляется ниже),
  // поэтому дефолтное окно по датам заменяется на «любая сделка пачки». $1/$2 всё
  // равно обязаны встретиться в тексте запроса, иначе Postgres не типизирует
  // параметр (42P18) — тот же приём, что в ветке STAGE_NOW_STAGE_IDS.
  let metricDateFilter = batchOn
    ? `$1::timestamptz IS NOT NULL AND $2::timestamptz IS NOT NULL`
    : `(
    d.created_at >= $1 AND d.created_at < $2
    OR d.sold_at >= $1 AND d.sold_at < $2
    OR d.delivered_at >= $1 AND d.delivered_at < $2
    OR d.reserved_at >= $1 AND d.reserved_at < $2
    OR d.confirmed_at >= $1 AND d.confirmed_at < $2
    OR d.lost_at >= $1 AND d.lost_at < $2
  )`;
  let extraJoin = '';
  // Объект ячейки метрики (см. DrillRule.object): 'calls' — список показывает
  // сделки со звонком, а ячейка считает звонки; UI не сверяет такой итог.
  let population: 'calls' | 'activities' | undefined;

  if (metricFilter && STAGE_NOW_STAGE_IDS.has(metricFilter)) {
    // Снимок «Стадии (сейчас)» — период игнорируется целиком, фильтр — ТЕКУЩИЙ
    // d.stage_id этой группы (список ids — наши же константы, не пользовательский
    // ввод, инлайним напрямую вместо позиционного параметра, чтобы не сдвигать
    // нумерацию $1/$2 ниже). ПРИМЕЧАНИЕ: $1/$2 всё равно ОБЯЗАНЫ где-то встретиться
    // в тексте запроса — иначе Postgres кидает 42P18 «could not determine data type
    // of parameter $1» (параметр без единого упоминания в SQL не типизируется).
    // `$1::timestamptz IS NOT NULL` — заведомо истинно (from/to всегда валидные ISO-
    // строки), просто даёт параметру тип и не меняет результат.
    const ids = STAGE_NOW_STAGE_IDS.get(metricFilter)!;
    metricDateFilter = `d.stage_id IN (${ids.map(id => `'${id.replace(/'/g, "''")}'`).join(',')}) AND $1::timestamptz IS NOT NULL AND $2::timestamptz IS NOT NULL`;
  } else if (metricFilter && STAGE_ENTERED_DRILL.has(metricFilter)) {
    // «Вошло в стадию: …» — первый вход сделки в стадию группы внутри периода.
    // Воронка метрики (перв./повт./все) зашита в её id и НЕ зависит от scope
    // отчёта — как и в ячейке (stageEntered.ts считает по funnels.is_repeat).
    const def = STAGE_ENTERED_DRILL.get(metricFilter)!;
    const ids = def.stageIds.map(id => `'${id.replace(/'/g, "''")}'`).join(',');
    // DISTINCT ON — первый вход в стадию группы + МЕНЕДЖЕР ЭТОГО СОБЫТИЯ (ровно
    // как в ячейке: stageEntered.ts атрибутирует по deal_events.manager_id).
    extraJoin = `JOIN (
      SELECT DISTINCT ON (de.deal_id) de.deal_id, de.event_at AS first_at, de.manager_id
      FROM deal_events de
      WHERE de.stage_id IN (${ids})
      ORDER BY de.deal_id, de.event_at ASC
    ) _se ON _se.deal_id = d.deal_id AND _se.first_at >= $1 AND _se.first_at < $2`;
    mgrOneTpl = '_se.manager_id = %P%::bigint';
    mgrManyTpl = '_se.manager_id = ANY(%P%::bigint[])';
    metricDateFilter = def.funnel === 'primary'
      ? `d.funnel_id IN (SELECT id FROM funnels WHERE is_repeat = false)`
      : def.funnel === 'repeat'
        ? `d.funnel_id IN (SELECT id FROM funnels WHERE is_repeat = true)`
        : '1=1';
  } else if (metricFilter && DEALS_IN_WORK_METRIC_IDS.includes(metricFilter)) {
    // «Сделок в работе» (перв./повт./все) — период игнорируется, фильтр — семантика
    // sa.stages.stage_type = 'WORK' (см. stageSnapshot.ts); перв./повт./все уже
    // разруливает funnelFilter (scope=primary/repeat/all) выше. Тот же приём с $1/$2
    // (см. комментарий в ветке STAGE_NOW_STAGE_IDS выше).
    extraJoin = `JOIN stages _s_work ON _s_work.id = d.stage_id`;
    metricDateFilter = `_s_work.stage_type = 'WORK' AND $1::timestamptz IS NOT NULL AND $2::timestamptz IS NOT NULL`;
  } else if (metricFilter && NO_DEAL_LIST_METRIC_IDS.includes(metricFilter)) {
    // Списка сделок у метрики не существует (план/календарь/рейтинг/снапшот) —
    // честно отдаём пустоту с признаком noRule, а не «сделки с любой
    // активностью» (аудит 02.09). UI показывает объяснение.
    return NextResponse.json({ deals: [], total_count: 0, total_amount: 0, noRule: 'no_deal_list' });
  } else if (metricFilter && DRILL_RULES[metricFilter]) {
    // Метрика со своим движком: явное правило населения (features/reports/engine/
    // drillRules.ts) — звонки, «тишина», «без звонка», скорость до цены.
    const rule = DRILL_RULES[metricFilter];
    if (rule.join) extraJoin = rule.join;
    if (rule.mgrOne) mgrOneTpl = rule.mgrOne;
    if (rule.mgrMany) mgrManyTpl = rule.mgrMany;
    if (rule.object === 'call') population = 'calls';
    if (rule.object === 'activity') population = 'activities';
    metricDateFilter = `(${rule.where})`;
  } else if (metricFilter) {
    // «Товары КЦ в сделке» (миграция 325): список — ВСЕ сделки охвата ячейки (и с товарами, и без),
    // не только числитель: в панели у каждой отметка «есть/нет/товаров нет» и фильтр «только
    // несовпадения». Охват — «Кол-во сделок» той же воронки (тот же created_at).
    const legs = resolveDrilldownLegs(kcGoodsDrillBaseMetricId(metricFilter) ?? metricFilter, await loadMetrics());
    const metric = legs[0] ?? null;
    if (!metric?.dateField) {
      // Правила нет — раньше здесь молча оставалось дефолтное окно «любая дата
      // стадии в периоде», и человек получал ПРАВДОПОДОБНЫЙ, но не тот список
      // (аудит 02.09: так вело себя 91 метрика). Теперь честный признак.
      return NextResponse.json({ deals: [], total_count: 0, total_amount: 0, noRule: 'no_rule' });
    }
    if (metric?.dateField) {
      if (metric.source === 'deal_events') {
        // Event-sourced metric (e.g. called_deals_count): deal has a matching event in period
        const evtConds = metric.filters.map(f => resolveFilterClause(f, 'de')).filter(Boolean);
        extraJoin = `JOIN (
          SELECT DISTINCT de.deal_id FROM deal_events de
          WHERE ${batchOn ? `de.${metric.dateField} IS NOT NULL` : `de.${metric.dateField} >= $1 AND de.${metric.dateField} < $2`}
            ${evtConds.length ? 'AND ' + evtConds.join(' AND ') : ''}
        ) _evt ON _evt.deal_id = d.deal_id`;
        metricDateFilter = '1=1';
      } else {
        // Deals-sourced: same date window + filters the metric itself uses in sqlGen.
        // Multiple legs (composite numerators/sums, see resolveDrilldownLegs) are UNION'd (OR) so
        // every disjoint slice's deals show up, not just the first leg's.
        // IMPORTANT (incident #2351, root cause of the #2348 rollback): this string is spliced
        // into `WHERE ${metricDateFilter} ${dimensionFilter} ...` (see below) with `dimensionFilter`
        // itself starting with `AND ...`. Since SQL binds AND tighter than OR, an UNwrapped
        // "(leg1) OR (leg2)" reads as "(leg1) OR ((leg2) AND managerId=... AND ...)" — the first
        // leg matches with NO dimension/funnel/client filters at all. MUST stay wrapped in one
        // outer set of parens so the whole multi-leg OR binds as a single unit before AND.
        metricDateFilter = '(' + legs
          .map(leg => {
            const conds = [
              // Пачка — уже готовое население: у метрики остаётся только «событие
              // случилось», без рамок периода (та же замена, что в sqlGen::genDealsExpr).
              batchOn ? `${dateFieldExpr(leg.dateField)} IS NOT NULL` : `${dateFieldScope(leg.dateField!)} AND ${dateFieldExpr(leg.dateField)} >= $1 AND ${dateFieldExpr(leg.dateField)} < $2`,
              ...leg.filters.map(f => resolveFilterClause(f, 'd')).filter(Boolean),
            ];
            return `(${conds.join(' AND ')})`;
          })
          .join(' OR ') + ')';
      }
    }
  }

  // ── Dimension filter ──────────────────────────────────────────────────────
  // managerId и productGroup независимы и КОМПОЗИРУЮТСЯ (дрилл «группа × менеджер»
  // из мини-отчёта шлёт оба).
  const params: unknown[] = [fromDate.toISOString(), toExcl.toISOString()];
  let dimensionFilter = '';
  /** Ограничение по пачке (режим «Последние N закрытых сделок»). */
  let batchFilter = '';

  // Список сделок пачки. Считается тем же движком, что и сама выборка отчёта
  // (dealBatches.selectBatchDeals), с теми же фильтрами сделок — иначе список и
  // ячейка разъедутся. Ограничение по менеджерам берём из дрилла: строка менеджера —
  // его пачка, «Итого»/отдел — пачки всех.
  if (batchOn) {
    const mgrs = managerId ? [managerId] : managerIds.length ? managerIds : null;
    const sel = await selectBatchDeals({
      size: batchSize,
      useZombies: batchZombies,
      managerIds: mgrs,
      extraWhere: dealFilterSql || undefined,
      // Те же пилюли, что режут пачку в таблице (byManagers): иначе список
      // окажется шире ячейки ровно на сделки другой воронки.
      funnelScope: scope === 'primary' ? 'primary' : scope === 'repeat' ? 'repeat' : 'all',
      clientType: clientType === 'b2c' ? 'b2c' : clientType === 'b2b' ? 'b2b' : 'all',
    });
    params.push(sel.dealIds);
    // ОТДЕЛЬНАЯ переменная, а не dimensionFilter: ниже ветка managerId делает
    // `dimensionFilter = ...` (присваивание, не +=) и стирала этот кусок вместе с
    // типизацией $1/$2 — дрилл падал 42P18 «could not determine data type of
    // parameter $1» (живой баг 28.09, найден по логу самого SQL).
    // $1/$2 (период) в режиме пачек не нужны ни одной ветке, но обязаны встретиться
    // в тексте запроса: параметр без единого упоминания Postgres не типизирует.
    batchFilter = ` AND $1::timestamptz IS NOT NULL AND $2::timestamptz IS NOT NULL`
      + ` AND d.deal_id = ANY($${params.length}::bigint[])`;
  }

  if (companyId && /^\d+$/.test(companyId)) {
    params.push(Number(companyId));
    dimensionFilter += ` AND d.company_id = $${params.length}`;
  }
  if (contactId && /^\d+$/.test(contactId)) {
    params.push(Number(contactId));
    dimensionFilter += ` AND d.contact_id = $${params.length}`;
  }

  if (managerId) {
    params.push(managerId);
    dimensionFilter = `AND ${mgrOneTpl.replace('%P%', `$${params.length}`)}`;
  }
  if (managerIds.length) {
    params.push(managerIds);
    dimensionFilter += ` AND ${mgrManyTpl.replace('%P%', `$${params.length}`)}`;
  }
  if (productGroups.length) {
    // Группа товарных групп: та же семантика значений, что у одиночного
    // productGroup выше (kc — id/'__none__', by_max — имя/'Без группы').
    const withNull = productGroups.some(g => g === '__none__' || g === 'Без группы');
    const rest = productGroups.filter(g => g !== '__none__' && g !== 'Без группы');
    const parts: string[] = [];
    if (pgMode === 'kc') {
      if (rest.length) { params.push(rest); parts.push(`d.product_group_id::text = ANY($${params.length}::text[])`); }
      if (withNull) parts.push('d.product_group_id IS NULL');
    } else {
      if (rest.length) { params.push(rest); parts.push(`d.head_group_name = ANY($${params.length}::text[])`); }
      if (withNull) parts.push('d.head_group_name IS NULL');
    }
    if (parts.length) dimensionFilter += ` AND (${parts.join(' OR ')})`;
  }
  if (productGroup !== null) {
    if (pgMode === 'kc') {
      if (productGroup === '__none__') {
        dimensionFilter += ` AND d.product_group_id IS NULL`;
      } else {
        params.push(productGroup);
        dimensionFilter += ` AND d.product_group_id::text = $${params.length}`;
      }
    } else {
      // by_max
      if (productGroup === 'Без группы' || productGroup === '__none__') {
        dimensionFilter += ` AND d.head_group_name IS NULL`;
      } else {
        params.push(productGroup);
        dimensionFilter += ` AND d.head_group_name = $${params.length}`;
      }
    }
  }

  // Подытог отдела: сделки менеджеров этого отдела (department_id из org_resolved_hierarchy)
  if (teamId) {
    // 'my' — сентинел «мои отделы по оргструктуре» из ЛК (/manager/me передаёт
    // managerId="my", CategoryDealsList шлёт его сюда как teamId — см.
    // features/manager-card/ui/ManagerCardPage.tsx). Фикс 30.07: раньше 'my'
    // уходил сырым в uuid-параметр department_id → 22P02 `invalid input syntax
    // for type uuid: "my"` (ошибки в app.log) → 500 → пустой список сделок.
    // Резолв — тот же паттерн, что в app/api/manager-card/daily-sales/route.ts.
    // Не-uuid значения (например '__no_team__' у группы «Без отдела») отсекаем ДО
    // SQL — раньше любой такой teamId ронял запрос тем же 22P02; теперь честный
    // пустой список (managerIdsWhere([]) → '1=0').
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const teamDeptIds = (teamId === 'my'
      ? (session.bitrixUserId
          ? (await getCallControlManagedDepts(session.bitrixUserId)).map(m => m.deptId)
          : [])
      : [teamId]).filter(id => UUID_RE.test(id));
    const res = teamDeptIds.length
      ? await analyticsDb().query<{ id: string }>(
          `SELECT manager_bitrix_user_id::text AS id
             FROM sa.org_resolved_hierarchy
            WHERE department_id = ANY($1::uuid[]) AND is_active = true`,
          [teamDeptIds],
        ).catch(e => { console.error('[reports/deals] запрос отделов команды упал:', e instanceof Error ? e.message : e); throw e; })
      : { rows: [] as { id: string }[] };
    dimensionFilter += ` AND ${managerIdsWhere(res.rows.map(r => r.id).filter(id => /^\d+$/.test(id)))}`;
  }

  // Фильтры отчёта по отделам и типу аккаунтов (manager*/logist*) сужают цифры в
  // самом отчёте, поэтому обязаны сужать и список сделок — для ЛЮБОЙ цели дрилл-дауна
  // (раньше применялись только при all=1, из-за чего дрилл по товарной группе
  // показывал сделки всех отделов и не сходился с цифрой).
  if (departmentIds.length || (accountType && accountType !== 'all')) {
    // Оргструктура (org_resolved_hierarchy/departments) переехала в sa (задача Серёги
    // 13.07) → читаем из analyticsDb; employees остаётся в system → systemDb.
    let allowed: Set<string> | null = null;
    if (departmentIds.length) {
      const res = await analyticsDb().query<{ id: string }>(
        `SELECT DISTINCT manager_bitrix_user_id::text AS id
           FROM sa.org_resolved_hierarchy
          WHERE department_id IN (SELECT id FROM sa.departments WHERE bitrix_department_id::text = ANY($1::text[]))
            AND is_active = true`,
        [departmentIds],
      ).catch(e => { console.error('[reports/deals] запрос отделов отчёта упал:', e instanceof Error ? e.message : e); throw e; });
      allowed = new Set(res.rows.map(r => r.id));
    }
    if (accountType && accountType !== 'all') {
      const prefix = accountType === 'logists' ? 'logist' : 'manager';
      const res = await systemDb().query<{ id: string; login: string | null }>(
        `SELECT bitrix_user_id::text AS id, bitrix_login AS login FROM employees WHERE is_active = true`,
      );
      const byPrefix = new Set(res.rows.filter(r => (r.login ?? '').toLowerCase().startsWith(prefix)).map(r => r.id));
      allowed = allowed ? new Set([...allowed].filter(id => byPrefix.has(id))) : byPrefix;
    }
    if (allowed) {
      dimensionFilter += ` AND ${managerIdsWhere([...allowed].filter(id => /^\d+$/.test(id)))}`;
    }
  }

  // Marketing dimension filter. «Филиал» — менеджерское измерение (по менеджеру сделки);
  // остальные — список source_id из system.marketing_sources.
  // Composes with managerId (drilldown «источник → менеджеры → сделки»).
  if (sourceDim && sourceVal !== null) {
    // Источник, «Филиал»/«Отдел» (менеджеры сделки), «Товарная группа» — одна точка с движками.
    dimensionFilter += ` AND ${await dimensionWhere(sourceDim, sourceVal)}`;
  }

  const db = analyticsDb();

  // ── Срез сессии (аудит доступа 09.09): любой список сделок — только сделки
  // менеджеров среза, какие бы managerId/managerIds/all=1/departmentIds/contactId/
  // companyId ни пришли от клиента. Админ — без ограничения.
  const access = await getSessionScope(session);
  if (access.kind !== 'all') {
    if (managerId && !canSeeManager(access, String(managerId))) {
      return NextResponse.json({ error: 'Сделки этого менеджера вам недоступны' }, { status: 403 });
    }
    const allowed = [...access.managerIds].filter(id => /^\d+$/.test(id));
    if (allowed.length === 0) return NextResponse.json({ deals: [], total_count: 0, total_amount: 0 });
    dimensionFilter += ` AND ${managerIdsWhere(allowed)}`;
  }

  // «По товарам: детально» (задача 28.10, см. features/reports/engine/productDetail.ts):
  // клик по цифре товара — те же сделки, суженные до «есть этот товар» + статус.
  // Добавляется в dimensionFilter ПОСЛЕ всех веток выше (ветка managerId делает
  // присваивание, не +=, и стёрла бы условие).
  const productName = sp.get('productName');
  const productStatus = sp.get('productStatus') as ProductStatus | null;
  if (productName !== null) {
    params.push(productName.trim() || '(без названия)');
    dimensionFilter += ` AND EXISTS (SELECT 1 FROM jsonb_array_elements(${DEAL_PRODUCTS_ARR}) _pn
      WHERE ${productKeySql('_pn')} = $${params.length})`;
  }
  if (productStatus && PRODUCT_STATUSES.includes(productStatus)) {
    dimensionFilter += ` AND d.stage_id IN (SELECT id FROM stages WHERE ${productStatusStageWhere(productStatus, '')})`;
  }

  if (sp.get('mode') === 'products') {
    // Тот же WHERE, что у списка и итога ниже, но без LIMIT — агрегат по всем
    // сделкам выборки. Статусы — те же условия, что у фильтра productStatus выше.
    const st = (s: ProductStatus) => productStatusStageWhere(s, 'l.st_');
    const productsSql = `
      WITH base AS (
        SELECT d.deal_id, _ps.event_type AS st_event_type, _ps.name AS st_name, ${DEAL_PRODUCTS_ARR} AS prods
        FROM deals d
        ${extraJoin}
        LEFT JOIN stages _ps ON _ps.id = d.stage_id
        WHERE ${metricDateFilter}
          ${dimensionFilter}
          ${batchFilter}
          ${funnelFilter}
          ${clientFilter}
          ${dealFilterWhere}
      ),
      lines AS (
        SELECT b.deal_id, b.st_event_type, b.st_name,
               ${productKeySql('pl')} AS product,
               pl->>'head_group_name' AS grp,
               (pl->>'head_group_id') IS NOT NULL
                 AND (pl->>'head_group_id')::bigint IN (${SERVICE_HEAD_GROUP_IDS.join(', ')}) AS service,
               COALESCE((pl->>'sum')::numeric, 0) AS line_sum
        FROM base b, jsonb_array_elements(b.prods) pl
      )
      SELECT l.product,
        mode() WITHIN GROUP (ORDER BY l.grp) AS grp,
        bool_or(l.service) AS service,
        COUNT(DISTINCT l.deal_id)::int AS deals,
        COUNT(DISTINCT l.deal_id) FILTER (WHERE ${st('sale')})::int AS sold,
        COUNT(DISTINCT l.deal_id) FILTER (WHERE ${st('shipment')})::int AS shipped,
        COUNT(DISTINCT l.deal_id) FILTER (WHERE ${st('refusal')})::int AS lost,
        COUNT(DISTINCT l.deal_id) FILTER (WHERE ${st('no_stock')})::int AS no_stock,
        COUNT(DISTINCT l.deal_id) FILTER (WHERE ${st('expensive')})::int AS expensive,
        SUM(l.line_sum) AS amount,
        COALESCE(SUM(l.line_sum) FILTER (WHERE ${st('sale')}), 0) AS sold_amount,
        COALESCE(SUM(l.line_sum) FILTER (WHERE ${st('shipment')}), 0) AS shipped_amount,
        COALESCE(SUM(l.line_sum) FILTER (WHERE ${st('refusal')}), 0) AS lost_amount
      FROM lines l
      GROUP BY l.product
      ORDER BY deals DESC, amount DESC
      LIMIT 5000
    `;
    const productsTotalSql = `
      SELECT COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE jsonb_array_length(${DEAL_PRODUCTS_ARR}) = 0)::int AS no_products
      FROM deals d
      ${extraJoin}
      WHERE ${metricDateFilter}
        ${dimensionFilter}
        ${batchFilter}
        ${funnelFilter}
        ${clientFilter}
        ${dealFilterWhere}
    `;
    const [pr, tr] = await Promise.all([
      db.query<Record<string, string | number | boolean | null>>(productsSql, params),
      db.query<{ total: number; no_products: number }>(productsTotalSql, params),
    ]).catch(e => { console.error('[reports/deals] товары упали:', e instanceof Error ? e.message : e); throw e; });
    const body: ProductDetailResponse = {
      rows: pr.rows.map(r => ({
        product: String(r.product),
        group: (r.grp as string | null) ?? null,
        service: !!r.service,
        deals: Number(r.deals), sold: Number(r.sold), shipped: Number(r.shipped),
        lost: Number(r.lost), noStock: Number(r.no_stock), expensive: Number(r.expensive),
        amount: Number(r.amount), soldAmount: Number(r.sold_amount),
        shippedAmount: Number(r.shipped_amount), lostAmount: Number(r.lost_amount),
      })),
      totalDeals: tr.rows[0]?.total ?? 0,
      noProductDeals: tr.rows[0]?.no_products ?? 0,
    };
    return NextResponse.json(body);
  }

  const sql = `
    SELECT
      d.deal_id,
      d.deal_name,
      d.amount,
      d.created_at,
      d.reserved_at,
      d.confirmed_at,
      d.sold_at,
      d.delivered_at,
      d.lost_at,
      -- Первый переход в стадию (скалярные подзапросы — прямой JOIN deal_events дублирует строки).
      -- Стадии матчатся по имени: точных «Запрос логисту»/«Есть цена дешевле» в Битриксе нет,
      -- это «Сделал запрос снабженцу…» и «Есть цена дешевле… / Есть ниже цена» по всем воронкам.
      (SELECT MIN(de.event_at) FROM deal_events de
        WHERE de.deal_id = d.deal_id
          AND de.stage_id IN (SELECT id FROM stages WHERE name ILIKE 'Сделал запрос снабженцу%')
      ) AS logist_request_at,
      (SELECT MIN(de.event_at) FROM deal_events de
        WHERE de.deal_id = d.deal_id
          AND de.stage_id IN (SELECT id FROM stages WHERE name ILIKE 'Есть цена дешевле%' OR name ILIKE 'Есть ниже цена%')
      ) AS cheaper_price_at,
      NULL::timestamptz AS expected_close_date,  -- нет в sa.deals; форму ответа сохраняем
      -- «Дело на»: срок ближайшего открытого дела (lib/reports/nextActivity.ts, 02.12)
      ${nextActivityAtSql('d', 's')} AS next_activity_at,
      d.source_id,
      d.contact_id::text AS contact_id,
      d.company_id::text AS company_id,
      d.current_manager_id::text AS manager_id,
      -- Зомби пачки: внутри выборки «последние N закрытых» открытая сделка может
      -- оказаться только по зомби-правилу, значит признак вычисляется прямо здесь,
      -- без отдельного параметра (правка владельца 28.09: «надо как-то их пометить»).
      (${batchOn ? `d.sold_at IS NULL AND d.delivered_at IS NULL AND d.lost_at IS NULL` : 'false'}) AS is_zombie,
      s.name  AS stage_name,
      s.event_type AS stage_event_type,
      pg.name AS product_group_name,
      d.head_group_name,
      f.name  AS funnel_name
    FROM deals d
    ${extraJoin}
    LEFT JOIN stages s          ON s.id  = d.stage_id
    LEFT JOIN product_groups pg ON pg.id = d.product_group_id
    LEFT JOIN funnels f         ON f.id  = d.funnel_id
    WHERE ${metricDateFilter}
      ${dimensionFilter}
      ${batchFilter}
      ${funnelFilter}
      ${clientFilter}
      ${dealFilterWhere}
    ORDER BY COALESCE(d.sold_at, d.delivered_at, d.created_at) DESC
    LIMIT 1000
  `;

  // Задача #2369: список выше режется LIMIT 1000, а строка «Итого: N сделок · X ₽»
  // во фронте (DrilldownDrawer.tsx) раньше считала count/sum reduce'ом по этому же
  // обрезанному массиву — при выборках >1000 «Итого» было занижено. Отдельный лёгкий
  // COUNT/SUM без LIMIT по тому же WHERE (тот же metricDateFilter — включая
  // OR-legs-в-скобках из #2351 — + dimensionFilter/funnelFilter/clientFilter,
  // тот же extraJoin) даёт полный агрегат независимо от урезанного списка.
  const countSql = `
    SELECT COUNT(*)::int AS total_count, COALESCE(SUM(d.amount), 0)::numeric AS total_amount
    FROM deals d
    ${extraJoin}
    WHERE ${metricDateFilter}
      ${dimensionFilter}
      ${batchFilter}
      ${funnelFilter}
      ${clientFilter}
      ${dealFilterWhere}
  `;

  // Диагностика 28.09: дрилл в режиме пачек падал 42P18, а из лога было не понять,
  // КАКОЙ из запросов роута виноват (стек показывает только обёртку пула). Логируем
  // сам текст и форму параметров — один раз, при ошибке.
  const runQuery = async <T extends import('pg').QueryResultRow>(text: string, tag: string) => {
    try {
      return await db.query<T>(text, params);
    } catch (e) {
      console.error(`[reports/deals] ${tag} упал: ${e instanceof Error ? e.message : e}`);
      console.error(`[reports/deals] batchOn=${batchOn} metricFilter=${metricFilter || '—'} params=${params.map(p => Array.isArray(p) ? `array(${p.length})` : typeof p).join(',')}`);
      console.error(`[reports/deals] SQL: ${text.replace(/\s+/g, ' ').slice(0, 600)}`);
      throw e;
    }
  };

  const [res, countRes, mgrInfo, srcMap] = await Promise.all([
    runQuery<Record<string, unknown>>(sql, 'список'),
    runQuery<{ total_count: number; total_amount: string }>(countSql, 'итог'),
    loadManagerInfoMap(),
    loadSourceMap(),
  ]);
  const totalCount = countRes.rows[0]?.total_count ?? 0;
  const totalAmount = Number(countRes.rows[0]?.total_amount ?? 0);

  const deals = (await dealClientNames(res.rows as {
    contact_id: string | null;
    company_id: string | null;
    manager_id: string;
    source_id: string | null;
    head_group_name: string | null;
    product_group_name: string | null;
  }[])).map(r => ({
    ...r,
    manager_name: mgrInfo.get(r.manager_id)?.name ?? (r.manager_id ? `#${r.manager_id}` : null),
    source_name: r.source_id ? sourceLabel(srcMap.get(r.source_id)?.name, r.source_id) : null,
    product_group_display: pgMode === 'by_max'
      ? (r.head_group_name    ?? 'Без группы')
      : (r.product_group_name ?? 'Без группы'),
    // Задача #2385: группировка «По отделу/По филиалу» в списке сделок drill-down —
    // тот же teamId/teamName/branchName, что byManagers.ts кладёт в ReportRow (см.
    // ManagerInfo.department/departmentId в lib/marketing/sources.ts), просто по
    // менеджеру сделки. branch фолбэк ('СПб') — то же правило заказчика, что и в
    // grouping.ts (applyGrouping) и byManagers.ts.
    team_id: mgrInfo.get(r.manager_id)?.departmentId ?? null,
    team_name: mgrInfo.get(r.manager_id)?.department ?? null,
    branch_name: mgrInfo.get(r.manager_id)?.branch ?? 'СПб',
  }));

  // Отметка «Товары КЦ в сделке» — по запросу панели (kcGoods=1: режим «Категория КЦ») и всегда в
  // разбивке самой метрики. Отдельный запрос по id сделок списка (≤ 1000), без N+1; до миграции
  // 325 отметок нет (null), список не падает.
  let kcMarks: Awaited<ReturnType<typeof fetchKcGoodsMarks>> = null;
  if ((sp.get('kcGoods') === '1' || isKcGoodsMetric(metricFilter)) && deals.length > 0) {
    try {
      kcMarks = await fetchKcGoodsMarks(db, deals.map(d => String((d as unknown as { deal_id: unknown }).deal_id)));
    } catch (e) {
      console.error(`[reports/deals] отметки КЦ: ${e instanceof Error ? e.message : e}`);
    }
  }
  const dealsOut = kcMarks
    ? deals.map(d => ({ ...d, kc_goods: kcMarks!.get(String((d as unknown as { deal_id: unknown }).deal_id)) ?? null }))
    : deals;

  return NextResponse.json({ deals: dealsOut, total_count: totalCount, total_amount: totalAmount, ...(population ? { population } : {}), ...(kcMarks ? { kcGoods: true } : {}) });
}

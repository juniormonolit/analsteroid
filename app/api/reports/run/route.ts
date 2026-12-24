import { addComparisonOnlyRows } from '@/features/reports/engine/compOnlyRows';
import { resolveSourceAttrFilters } from '@/lib/marketing/sources';
import { NextRequest, NextResponse } from 'next/server';
import { reportFiltersError } from '@/lib/reports/requestValidation';
import { reportFailureText } from '@/lib/reports/reportError';
import { getSession } from '@/lib/auth/session';
import { loadMetrics, resolveMetricIds, withDependencies } from '@/lib/metrics/catalog';
import { fetchByManagers } from '@/features/reports/engine/byManagers';
import { fetchByProductGroups } from '@/features/reports/engine/byProductGroups';
import { fetchBySources } from '@/features/reports/engine/bySources';
import { parseSourceAttrKey } from '@/lib/marketing/sourceAttrs';
import { fetchByDealBuckets } from '@/features/reports/engine/byDealBuckets';
import { fetchByClients } from '@/features/reports/engine/byClients';
import { fetchManagerActivity, getCalendarWorkingDaysInPeriod } from '@/features/reports/engine/managerActivity';
import { fetchBookingCallRate } from '@/features/reports/engine/bookingCallRate';
import { fetchStageConversions, STAGE_PAIRS, type StageConversionRow } from '@/features/reports/engine/stageConversions';
import { fetchPriceObjectionConversion } from '@/features/reports/engine/priceObjectionConversion';
import { fetchPriceSpeed, type PriceSpeedRow } from '@/features/reports/engine/priceSpeed';
import { fetchCalledConversion, CALLED_CONVERSION_HIDDEN_IDS } from '@/features/reports/engine/calledConversion';
import { fetchStageEntered, STAGE_ENTERED_GROUP_KEYS, STAGE_ENTERED_METRIC_IDS, stageEnteredMetricIds } from '@/features/reports/engine/stageEntered';
import {
  fetchCallsBaseMetrics, fetchDealCallAdditive, fetchTouchAndFirstCallMedians, fetchCallSilence,
  GRAND_TOTAL_KEY,
  type Bucket, type CallsBaseRow, type DealCallAdditiveRow, type TouchAndFirstCallRow,
} from '@/features/reports/engine/callsMetrics';
import {
  fetchClientMetrics, clientMetricsToRecord, CLIENT_METRIC_IDS, CLIENTS_GRAND_TOTAL_KEY,
  fetchClientTimeMetrics, clientTimeMetricsToRecord, CLIENT_TIME_METRIC_IDS,
  fetchClientFollowupMetrics, clientFollowupToRecord, CLIENT_FOLLOWUP_METRIC_IDS,
  fetchClientCohortMetrics, clientCohortToRecord, CLIENT_COHORT_METRIC_IDS,
  fetchActiveClients, clientActiveToRecord, CLIENT_ACTIVE_METRIC_IDS,
  fetchGroupBuyers, clientShareOf, CLIENT_SHARE_METRIC_IDS, CLIENT_BUYERS_METRIC_IDS,
  type ClientMetricsDimension,
} from '@/features/reports/engine/clientMetrics';
import { computeRatingValues } from '@/features/manager-card/engine/ratings';
import { fetchRequestResponse } from '@/features/reports/engine/requestResponse';
import { RESPONSE_SLUG, RESPONSE_SLUGS, RESPONSE_METRIC_IDS } from '@/lib/realizations/responseMetrics';
import { NoSnapshotError } from '@/lib/supplyPanel/http';
import { REALIZATION_SLUGS, REGIONS_SLUG, LOGIST_METRIC_IDS } from '@/lib/realizations/logistMetrics';
import { fetchLogistReport } from '@/features/reports/engine/realizationLogists';
import { canViewRealizations } from '@/lib/realizations/access';
import { computeCalculated, computeTotals, computeDelta } from '@/features/reports/engine/calculated';
import { applyGrouping } from '@/features/reports/engine/grouping';
import { enrichPlanMetrics } from '@/features/reports/engine/planMetrics';
import {
  OBJECT_METRIC_IDS, OBJECTS_GRAND_TOTAL_KEY, fetchObjectMetrics, objectMetricValues,
  resolveObjectScopeManagers, type ObjectAgg, type ObjectDim, type ObjectMetricId,
} from '@/features/reports/engine/objectMetrics';
import { periodDateStr } from '@/lib/period';
import { formatInTimeZone } from 'date-fns-tz';
import type { DealScope, ClientType, Grouping, ReportRow, ProductGroupMode, AccountType, CreatedTimeFilter, FirstTouchFilter } from '@/lib/metrics/types';
import { validateDealFilters } from '@/lib/metrics/dealFilters';
import { getSessionScope, scopeDeptIdsBitrix, canSeeManager } from '@/lib/org/sessionScope';
import { logReportRequest, withReportErrorLog } from '@/lib/activity/reports';
import { sectionOfPath } from '@/lib/activity/section';
import { RunProfile, SLOW_RUN_LOG_MS } from '@/lib/reports/runProfile';
import { createLimiter, reportRunConcurrency } from '@/lib/reports/runLimiter';
import { reportDbContext } from '@/lib/db/reportContext';
import { beginFlight, getCached, hashKey, inflight, type Flight, type RunResult } from '@/lib/reports/runCache';
import { STAGE_SNAPSHOT_METRIC_IDS, DEALS_IN_WORK_METRIC_IDS } from '@/features/reports/engine/stageSnapshot';
import { DELA_ZADACHI_METRIC_IDS } from '@/features/reports/engine/delaZadachiIds';
import type { Metric } from '@/lib/metrics/types';

const byClientsQueue = createLimiter(1);

/**
 * Валидация period/comparisonPeriod (баг найден 10.07 при работе над задачей "план
 * (на сегодня)"): при отсутствующем/битом comparisonPeriod (например, клиент не передал
 * поле вовсе) `comparisonPeriod.from` в compOpts падал с TypeError на undefined —
 * необработанное исключение отдавало 500 вместо честной 400-валидации. Проверяем оба
 * периода одинаково (симметрично), т.к. `period` тоже может прийти пустым/битым.
 */
function isValidPeriodInput(p: unknown): p is { from: string; to: string } {
  if (!p || typeof p !== 'object') return false;
  const from = (p as Record<string, unknown>).from;
  const to = (p as Record<string, unknown>).to;
  if (typeof from !== 'string' || typeof to !== 'string') return false;
  return !Number.isNaN(new Date(from).getTime()) && !Number.isNaN(new Date(to).getTime());
}

// Откуда запуск (sales/saved/<uuid> и т.п.) — для строки лога: какой именно сохранённый отчёт медленный.
function refererSection(req: NextRequest): string | undefined {
  const ref = req.headers.get('referer');
  if (!ref) return undefined;
  try { return sectionOfPath(new URL(ref).pathname) ?? undefined; } catch { return undefined; }
}

// Журнал «Большого брата»: сбой расчёта → report_error (lib/activity/reports.ts); успех пишется в конце handle.
const COMP_ONLY_SLUGS = new Set(['by-managers', 'by-product-groups', 'by-sources', 'by-deal-buckets', 'by-amount-buckets']);

export async function POST(req: NextRequest) {
  try {
    return await withReportErrorLog(req, handle);
  } catch (e) {
    // Без этого Next отдаёт 500 с пустым телом, и на экране остаётся голое «Ошибка:» (#14617).
    console.error('[reports/run]', e);
    return NextResponse.json({ error: reportFailureText(e) }, { status: 500 });
  }
}

// ── Кэш результатов (задача 08.12) ─────────────────────────────────────────────
// TTL: период (или сравнение) захватывает сегодня/вчера, режим пачек или метрики-снимки
// «сейчас» (стадии, в работе, дела и задачи) — 3 мин; целиком в прошлом — 6 ч.
const RECENT_TTL_MS = 3 * 60_000;
const PAST_TTL_MS = 6 * 60 * 60_000;
const NOW_SNAPSHOT_IDS = new Set<string>([...STAGE_SNAPSHOT_METRIC_IDS, ...DEALS_IN_WORK_METRIC_IDS, ...DELA_ZADACHI_METRIC_IDS]);
// Версия каталога: правка формулы/зависимостей метрики сбрасывает кэш. loadMetrics отдаёт
// один и тот же массив до своего обновления — хеш считается раз на обновление каталога.
const catalogVersions = new WeakMap<Metric[], string>();
function catalogVersion(all: Metric[]): string {
  let v = catalogVersions.get(all);
  if (!v) { v = hashKey(all); catalogVersions.set(all, v); }
  return v;
}

// Обёртка: идущий расчёт (single-flight) снимается при любом выходе — ошибка, 4xx, исключение.
// Ждущие тогда считают сами, а не висят.
async function handle(req: NextRequest) {
  const box: { flight?: Flight } = {};
  // Замеры блоков (задача 08.12): строка лога на медленный запуск + blocks_ms в журнале.
  const prof = new RunProfile();
  // Все SQL расчёта (analyticsDb внутри движков) — через ограничитель этого запуска.
  const ctx = { limit: createLimiter(reportRunConcurrency(), prof), stats: prof };
  try {
    return await reportDbContext.run(ctx, () => compute(req, box, prof));
  } finally {
    box.flight?.abandon();
  }
}

/** Ответ из сериализованного тела + свежая meta (meta первой — порядок ключей клиентам не важен). */
function jsonWithMeta(body: string, meta: Record<string, unknown>): NextResponse {
  return new NextResponse(`{"meta":${JSON.stringify(meta)},${body.slice(1)}`, {
    headers: { 'content-type': 'application/json' },
  });
}

async function compute(req: NextRequest, box: { flight?: Flight }, prof: RunProfile) {
  const t0 = Date.now();
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await req.json();
  // Аудит 29.09 (#8256): поля, которые движки вставляют в SQL, — до всего остального.
  const filtersError = reportFiltersError(body);
  if (filtersError) return NextResponse.json({ error: filtersError }, { status: 400 });
  const {
    reportSlug = 'by-managers',
    period,
    comparisonPeriod,
    metricIds = ['all_core'],
    dealScope = 'primary' as DealScope,
    clientType = 'all' as ClientType,
    grouping = 'none' as Grouping,
    departmentIds: requestedDepartmentIds,
    productGroupMode = 'kc' as ProductGroupMode,
    accountType = 'managers' as AccountType,
    managerId: requestedManagerId, // drilldown: restrict by-product-groups to one manager
    productGroupId,  // drilldown: restrict by-managers to one product group
    productGroupIds, // раздел «Графики» (мультиселект, задача 29.07): пустой/undefined = все группы
    sourceDimension, // by-sources: main dimension (brand/platform/contact_type/ad_channel/branch/source)
    sourceFilter,    // drilldown: { dimension, value } — restrict deals to one dimension value
    // Маркетинговые отчёты (владелец 27.10, «группировка по отделам как в основных»):
    // splitByTeam — строки «значение × отдел»; teamId — дрилл такой строки (uuid отдела).
    splitByTeam,
    splitByAttr,     // by-sources: группировка «По проекту / По типу / По виду» (14087)
    teamId: requestedTeamId,
    // Задача 1569: экспериментальные фильтры по нерабочему времени (сегментация,
    // НЕ персистится в SavedReport — см. FiltersMenu.tsx/SalesReportPage.tsx).
    createdTimeFilter = 'all' as CreatedTimeFilter,
    firstTouchFilter = 'all' as FirstTouchFilter,
    // «Фильтр сделок» (задача владельца 07.08): условия, режущие сам набор
    // сделок отчёта — до расчёта метрик, одинаково для числителя и знаменателя
    // конверсий. Валидация формы — validateDealFilters, разбор в SQL —
    // buildDealFilterWhere (lib/metrics/dealFilters.ts): поля и операторы из
    // белого списка, значения экранируются, потому что приходят от человека.
    dealFilters,
    // Режим «Последние N закрытых сделок» (ТЗ владельца 28.09): население отчёта
    // задаётся не периодом, а последними N закрытыми сделками КАЖДОГО менеджера.
    // { size, useZombies } | null. Работает только в разрезе by-managers: «последние
    // N сделок» — понятие менеджера, у товарной группы или источника его нет.
    batch: batchInput,
  } = body;

  if (sourceFilter && (typeof sourceFilter.dimension !== 'string' || typeof sourceFilter.value !== 'string')) {
    return NextResponse.json({ error: 'sourceFilter: dimension и value — строки' }, { status: 400 });
  }

  // Сделочные фильтры отчёта для СПЕЦ-ДВИЖКОВ (аудит владельца 31.08: «все
  // метрики должны подчиняться фильтрации отчёта») — единый объект, чтобы ни
  // один инжектор не забыл кусок набора (ровно так прозвон броней потерял
  // физиков/юриков, а остальные движки — вообще всё).
  const commonDealFilters = {
    clientType, productGroupMode, productGroupIds,
    createdTimeFilter, firstTouchFilter, dealFilters,
  };

  // «Ответы на запросы» (раздел «Реализация», задача #8034) — только роль
  // «Администратор» (и супер-админ); та же проверка, что у меню и /api/realizations/*.
  if ((RESPONSE_SLUGS.includes(reportSlug) || REALIZATION_SLUGS.includes(reportSlug)) && !canViewRealizations(session)) {
    return NextResponse.json({ error: 'Недостаточно прав: раздел «Реализация» доступен только роли «Администратор»' }, { status: 403 });
  }
  if (!isValidPeriodInput(period)) {
    return NextResponse.json({ error: 'period.from и period.to обязательны и должны быть валидными датами' }, { status: 400 });
  }
  if (!isValidPeriodInput(comparisonPeriod)) {
    return NextResponse.json({ error: 'comparisonPeriod.from и comparisonPeriod.to обязательны и должны быть валидными датами' }, { status: 400 });
  }
  // productGroupIds — новый мультиселект (раздел «Графики», задача 29.07): массив
  // строк, элементы валидируются движком (byManagers.ts/byProductGroups.ts →
  // productGroupFilter.ts, параметризованный SQL). Здесь — только форма/размер.
  if (productGroupIds !== undefined && (!Array.isArray(productGroupIds) || productGroupIds.length > 200 || productGroupIds.some((v: unknown) => typeof v !== 'string' || v.length > 200))) {
    return NextResponse.json({ error: 'productGroupIds должен быть массивом строк (макс. 200 элементов, каждая ≤200 символов)' }, { status: 400 });
  }

  const dealFiltersError = validateDealFilters(dealFilters);
  if (dealFiltersError) return NextResponse.json({ error: dealFiltersError }, { status: 400 });
  await resolveSourceAttrFilters(dealFilters);

  const start = Date.now();

  const allMetrics = await prof.time('catalog', () => loadMetrics());
  const requested = resolveMetricIds(metricIds, allMetrics);
  const withDeps = withDependencies(requested, allMetrics);
  const calculatedMetrics = withDeps.filter(m => m.metricType === 'calculated');

  // ── Срез сессии (аудит доступа 09.09, требование владельца) ──────────────────
  // До этого роут проверял только наличие сессии и верил departmentIds/managerId
  // из тела: любой РОП/логист получал отчёт по всей компании. Теперь: админ — всё;
  // РОП/Директор — пересечение запрошенных отделов со своими (пустой запрос =
  // весь свой срез); МОП/«Пользователь» — только собственные строки/сделки.
  const scope = await prof.time('scope', () => getSessionScope(session));
  let departmentIds: string[] | undefined = Array.isArray(requestedDepartmentIds) ? requestedDepartmentIds : undefined;
  let managerId: string | undefined = requestedManagerId;
  if (scope.kind !== 'all') {
    if (reportSlug === 'by-sources') {
      return NextResponse.json({ error: 'Разрез по источникам доступен только администраторам' }, { status: 403 });
    }
    if (managerId && !canSeeManager(scope, String(managerId))) {
      return NextResponse.json({ error: 'Этот менеджер вам недоступен' }, { status: 403 });
    }
    if (scope.kind === 'depts') {
      const eff = await prof.time('scope', () => scopeDeptIdsBitrix(scope, departmentIds));
      if (eff !== null && eff.length === 0) {
        return NextResponse.json({ error: 'Запрошенные отделы вне вашего доступа' }, { status: 403 });
      }
      departmentIds = eff ?? undefined;
    } else {
      const self = session.bitrixUserId;
      if (!self) return NextResponse.json({ error: 'Аккаунт не привязан к менеджеру Битрикса' }, { status: 403 });
      if (reportSlug === 'by-managers') departmentIds = undefined;            // строки режем ниже по scope.managerIds
      else if (reportSlug === 'by-product-groups' || reportSlug === 'by-deal-buckets' || reportSlug === 'by-amount-buckets') managerId = self;
      else return NextResponse.json({ error: 'Этот разрез доступен только руководителям и администраторам' }, { status: 403 });
    }
  }
  // Строки отчёта по менеджерам — только менеджеры среза (после fetch и после
  // дорисовки план-строк, которая могла добавить чужих).
  const filterScopedRows = (rows: ReportRow[]): ReportRow[] =>
    scope.kind === 'all' || reportSlug !== 'by-managers' ? rows : rows.filter(r => canSeeManager(scope, r.dimensionId));

  // Валидация режима пачек. Сравнение с прошлым периодом в нём отключено: «прошлая
  // пачка» — это отдельная сущность (графики по пачкам, вторая очередь), а не
  // календарный период, и мешать их в одной таблице нельзя.
  const batch = batchInput && typeof batchInput === 'object' && reportSlug === 'by-managers'
    ? {
        size: Math.min(5000, Math.max(5, Math.round(Number((batchInput as { size?: unknown }).size)) || 100)),
        useZombies: (batchInput as { useZombies?: unknown }).useZombies === true,
        // Номер пачки: 1 = последняя, 2 = предыдущая и т.д. Без него график по пачкам
        // считал все точки по одной и той же последней сотне и выходил прямой линией
        // (баг 28.09, владелец: «все выстраивается в линию»).
        batchIndex: Math.min(24, Math.max(1, Math.round(Number((batchInput as { batchIndex?: unknown }).batchIndex)) || 1)),
      }
    : null;

  // Состав выборки пачек — в ответ, чтобы шапка показала «сколько сделок у скольких
  // менеджеров» (замечание владельца 28.09: «не понятно, как считается кол-во входящих»).
  let batchMeta: { size: number; useZombies: boolean; deals: number; managers: number; zombies: number } | null = null;

  const opts = {
    period: { from: new Date(period.from), to: new Date(period.to) },
    dealScope,
    clientType,
    departmentIds,
    accountType,
    createdTimeFilter,
    firstTouchFilter,
    dealFilters,
  };
  const compOpts = {
    period: { from: new Date(comparisonPeriod.from), to: new Date(comparisonPeriod.to) },
    dealScope,
    clientType,
    departmentIds,
    accountType,
    createdTimeFilter,
    firstTouchFilter,
    dealFilters,
  };

  // Задача 10.07/1595: общие для обеих групп план-метрик даты — "сегодня" МСК и
  // календарные границы текущего/сравнительного периода.
  //
  // БАГ (найден по скрину владельца, «План (на сегодня)» = 812 500 у #2001 при верных
  // 656 250 у #2002 в ТОМ ЖЕ отчёте): UI (SalesReportPage) сериализует period как
  // `Date.toISOString()`. Для браузера в МСК полночь 01.07 МСК — это
  // `2026-06-30T21:00:00.000Z`, и прежний `new Date(...).toISOString().slice(0,10)`
  // давал «2026-06-30» — период планов расширялся на 30.06 (будний день!), и менеджеры,
  // у которых ЕСТЬ план на июнь, получали лишний июньский день (156 250 у #2001 →
  // 656 250 + 156 250 = 812 500), а у кого июньского плана нет (#2002) — число «случайно»
  // оставалось верным. Прямые curl-репродукции бага не ловили: они слали date-only
  // строки («2026-07-01»), у которых UTC-дата совпадает с календарной.
  //
  // Однако «просто конвертировать в МСК» тоже нельзя: браузер НЕ в МСК шлёт
  // «MSK-псевдо-UTC» (локальная полночь его пояса, see lib/period::msk()) — для него
  // конец дня приходит как `...T23:59:59.999Z`, и МСК-конвертация сдвинула бы `to` на
  // день ВПЕРЁД. Обе семьи клиентов (настоящий UTC-инстант из МСК-браузера и псевдо-UTC
  // из любого другого пояса) объединяет одно: `from` — это полночь НУЖНОЙ календарной
  // даты в каком-то поясе, `to` — конец дня нужной даты. Поэтому «полуденный» приём:
  // from + 12ч и to − 12ч попадают внутрь нужных суток при любом поясе клиента из
  // (-12..+12] (экзотика +13/+14 — Кирибати/NZDT — вне зоны пользователей). Голая
  // date-only строка (API-клиенты, curl) берётся буквально, без Date-роундтрипа.
  // periodDateStr вынесен в lib/period (задача 1610) — используется и здесь, и в
  // движках отчётов (managerActivity.ts и др., через Date-вариант periodDateStrFromInstant).
  const MSK_TZ = 'Europe/Moscow';
  // formatInTimeZone вместо toZonedTime().toISOString(): прод-хост живёт в MSK, а
  // toZonedTime сдвигает дату в расчёте на чтение ЛОКАЛЬНЫМИ геттерами — .toISOString()
  // (UTC-геттеры) на не-UTC хосте возвращал СЫРУЮ UTC-дату (в 00:00–02:59 МСК — вчерашнюю).
  const mskTodayStr = formatInTimeZone(new Date(), MSK_TZ, 'yyyy-MM-dd');
  const periodFromStr = periodDateStr(period.from, 'from');
  const periodToStr = periodDateStr(period.to, 'to');
  const compPeriodFromStr = periodDateStr(comparisonPeriod.from, 'from');
  const compPeriodToStr = periodDateStr(comparisonPeriod.to, 'to');

  // ── Кэш / склейка. Ключ — после проверок доступа: в нём уже срез сессии
  // (отделы/менеджеры, которых видит человек) — РОП не получит отчёт другого РОПа.
  // «Обновить» шлёт fresh: true — расчёт заново (и кладёт результат в кэш).
  const fresh = body.fresh === true;
  const { fresh: _fresh, ...bodyForKey } = body as Record<string, unknown>;
  void _fresh;
  const cacheKey = hashKey({
    v: 1,
    body: bodyForKey,
    scope: scope.kind === 'all' ? 'all' : scope,
    self: session.bitrixUserId ?? null,
    effective: { departmentIds: departmentIds ? [...departmentIds].sort() : null, managerId: managerId ?? null },
    catalog: catalogVersion(allMetrics),
    today: mskTodayStr,
  });
  const yesterdayStr = formatInTimeZone(new Date(Date.now() - 86_400_000), MSK_TZ, 'yyyy-MM-dd');
  const touchesRecent = periodToStr >= yesterdayStr || compPeriodToStr >= yesterdayStr || !!batch
    || withDeps.some(m => NOW_SNAPSHOT_IDS.has(m.id));
  const cacheTtlMs = touchesRecent ? RECENT_TTL_MS : PAST_TTL_MS;
  const metaBase = {
    period: { from: period.from, to: period.to },
    comparisonPeriod: { from: comparisonPeriod.from, to: comparisonPeriod.to },
  };
  if (!fresh) {
    const hit = getCached(cacheKey);
    let cached: RunResult | null = hit;
    if (!cached) {
      const waiting = inflight(cacheKey);
      if (waiting) cached = await prof.time('shared_flight', () => waiting);
    }
    if (cached) {
      void logReportRequest(session, req, body, { durationMs: Date.now() - t0, blocksMs: prof.blocksMs(), cacheHit: true });
      return jsonWithMeta(cached.body, {
        ...metaBase,
        ...cached.meta,
        cacheHit: true,
        ...(hit ? { cacheAgeMs: Date.now() - hit.storedAt } : { cacheShared: true }),
        durationMs: Date.now() - start,
      });
    }
  }
  box.flight = beginFlight(cacheKey);

  let currentRows: ReportRow[] = [];
  let compRows: ReportRow[] = [];

  // «Итого» для медианных метрик звонков (задача 10.07, п.7) — заполняется внутри
  // блока КОЛСТАТ ниже (если запрошены), читается при сборке totals в самом конце.
  // Значение — уже НАСТОЯЩАЯ медиана по всей видимой совокупности (GRAND_TOTAL_KEY
  // из callsMetrics.ts), не сумма/среднее по строкам — computeTotals() эти метрики
  // сознательно пропускает (aggregation_fn='none', не аддитивны).
  let callsMedianGrandTotals: {
    curBase?: CallsBaseRow; compBase?: CallsBaseRow;
    curTouch?: TouchAndFirstCallRow; compTouch?: TouchAndFirstCallRow;
  } | null = null;

  type MetricMap = Record<string, number | null>;
  let responseGrand: { cur: MetricMap; comp: MetricMap; groups: { cur: Record<'branch' | 'team', Record<string, MetricMap>>; comp: Record<'branch' | 'team', Record<string, MetricMap>> } } | null = null;
  let logistGrand: { cur: Record<string, number | null>; comp: Record<string, number | null> } | null = null;
  // Отдел строки маркетингового отчёта (uuid) — режет и разбивку «Менеджеры» её дрилла.
  const srcTeamId = typeof requestedTeamId === 'string' && requestedTeamId ? requestedTeamId : undefined;
  // ── Параллельный старт (задача 08.12 «долго грузит отчёты») ─────────────────────
  // Раньше ~10 блоков ниже шли строго друг за другом. Эти блоки строкам отчёта не
  // нужны — только период и фильтры, — поэтому стартуют вместе с базовым расчётом, а
  // применяются к строкам на прежних местах и в прежнем порядке (числа те же). Сколько
  // SQL одного отчёта идёт одновременно — ограничивает reportDbContext (runLimiter).
  const byMgrReport = reportSlug === 'by-managers';
  // Основной запрос считает только запрошенные метрики с зависимостями, а не весь каталог
  // (задача 08.12: «Базовый минимум» — 6 с на одном запросе ради 17 из 61+). Строки те же.
  const onlyMetricIds = withDeps.map(m => m.id);
  // Промис помечен обработанным: если отчёт упадёт раньше, чем дойдёт до блока, это не
  // unhandledRejection; сама ошибка всплывает при await на месте блока, как раньше.
  const early = <T,>(on: boolean, name: string, fn: () => Promise<T>): Promise<T> | null => {
    if (!on) return null;
    const p = prof.time(name, fn);
    p.catch(() => {});
    return p;
  };
  const activityMetricIds = [
    'manager_worked_days_count', 'manager_attendance_pct', 'manager_deals_per_worked_day',
  ];
  const hasActivityMetric = withDeps.some(m => activityMetricIds.includes(m.id));
  const bookingCallHiddenIds = [
    'booking_call_reserved_denom', 'booking_call_reserved_num',
    'booking_call_confirmed_denom', 'booking_call_confirmed_num',
  ];
  const hasBookingCallMetric = withDeps.some(m => bookingCallHiddenIds.includes(m.id));
  const stageConversionHiddenIds = [
    ...new Set(STAGE_PAIRS.flatMap(p => [`stage_${p.from}_denom`, `stage_${p.id}_num`])),
  ];
  const hasStageConversionMetric = withDeps.some(m => stageConversionHiddenIds.includes(m.id));
  const priceObjectionHiddenIds = [
    'stage_price_lower_denom_primary', 'stage_price_lower_denom_repeat',
    'stage_price_lower_to_reservation_num_primary', 'stage_price_lower_to_reservation_num_repeat',
    'stage_price_lower_to_sale_num_primary', 'stage_price_lower_to_sale_num_repeat',
    'stage_price_lower_to_lost_num_primary', 'stage_price_lower_to_lost_num_repeat',
    'stage_price_lower_to_shipment_num_primary', 'stage_price_lower_to_shipment_num_repeat',
  ];
  const hasPriceObjectionMetric = withDeps.some(m => priceObjectionHiddenIds.includes(m.id));
  const hasStageEnteredMetric = withDeps.some(m => STAGE_ENTERED_METRIC_IDS.includes(m.id));
  const hasCalledConversionMetric = withDeps.some(m => CALLED_CONVERSION_HIDDEN_IDS.includes(m.id));
  const callsMetricIds = [
    'calls_count', 'calls_count_repeat', 'calls_count_all',
    'calls_duration_out', 'calls_duration_out_repeat', 'calls_duration_out_all',
    'calls_duration_in', 'calls_duration_in_repeat', 'calls_duration_in_all',
    'calls_completed_duration_sum', 'calls_completed_duration_sum_repeat', 'calls_completed_duration_sum_orphan',
    'calls_completed_count', 'calls_completed_count_repeat', 'calls_completed_count_orphan',
    'calls_avg_duration', 'calls_avg_duration_repeat', 'calls_avg_duration_all',
    'calls_median_duration', 'calls_median_duration_repeat', 'calls_median_duration_all',
    'calls_first_call_duration_median', 'calls_first_call_duration_median_repeat', 'calls_first_call_duration_median_all',
    'calls_touch_speed_median', 'calls_touch_speed_median_repeat', 'calls_touch_speed_median_all',
    'calls_to_reservation_num', 'calls_to_reservation_num_repeat',
    'calls_to_reservation_denom', 'calls_to_reservation_denom_repeat',
    'calls_to_reservation_avg', 'calls_to_reservation_avg_repeat', 'calls_to_reservation_avg_all',
    'calls_missed_outbound', 'calls_missed_outbound_repeat', 'calls_missed_outbound_orphan',
    'calls_outbound_total', 'calls_outbound_total_repeat', 'calls_outbound_total_orphan',
    'calls_missed_rate', 'calls_missed_rate_repeat', 'calls_missed_rate_all',
    'calls_deals_no_call', 'calls_deals_no_call_repeat', 'calls_deals_no_call_all',
    'calls_silence_deals', 'calls_silence_deals_repeat', 'calls_silence_deals_all',
    'calls_outgoing_count', 'calls_outgoing_count_repeat', 'calls_outgoing_count_all',
    'calls_incoming_count', 'calls_incoming_count_repeat', 'calls_incoming_count_all',
  ];
  const hasCallsMetric = withDeps.some(m => callsMetricIds.includes(m.id));
  const activityP = early(hasActivityMetric && byMgrReport, 'activity', () => Promise.all([
      fetchManagerActivity(opts.period),
      getCalendarWorkingDaysInPeriod(opts.period),
      fetchManagerActivity(compOpts.period),
      getCalendarWorkingDaysInPeriod(compOpts.period),
    ]));
  const ratingP = early(withDeps.some(m => m.id === 'manager_rating') && byMgrReport, 'rating', () => Promise.all([
      computeRatingValues({ period: opts.period, clientType: opts.clientType }),
      computeRatingValues({ period: compOpts.period, clientType: compOpts.clientType }),
    ]));
  const bookingP = early(hasBookingCallMetric && byMgrReport, 'booking', () => Promise.all([
      fetchBookingCallRate(opts.period, commonDealFilters),
      fetchBookingCallRate(compOpts.period, commonDealFilters),
    ]));
  const stageConvP = early(hasStageConversionMetric && byMgrReport, 'stage_conv', () => Promise.all([
      fetchStageConversions(opts.period, commonDealFilters),
      fetchStageConversions(compOpts.period, commonDealFilters),
    ]));
  const priceObjectionP = early(hasPriceObjectionMetric && byMgrReport, 'price_objection', () => Promise.all([
      fetchPriceObjectionConversion(opts.period, commonDealFilters),
      fetchPriceObjectionConversion(compOpts.period, commonDealFilters),
    ]));
  const stageEnteredP = early(hasStageEnteredMetric && byMgrReport, 'stage_entered', () => Promise.all([
      fetchStageEntered(opts.period, commonDealFilters),
      fetchStageEntered(compOpts.period, commonDealFilters),
    ]));
  const calledConvP = early(hasCalledConversionMetric && byMgrReport, 'called_conv', () => Promise.all([
      fetchCalledConversion(opts.period, commonDealFilters),
      fetchCalledConversion(compOpts.period, commonDealFilters),
    ]));
  // Звонки: «сделки без звонка/до брони» и «тишина» строкам не нужны — стартуют сразу;
  // медианы и базовые счётчики ждут состав строк (скоуп «Итого») — ниже.
  const callsEarlyP = early(hasCallsMetric && byMgrReport, 'calls_early', () => Promise.all([
    fetchDealCallAdditive(opts.period),
    fetchCallSilence(opts.period.to),
    fetchDealCallAdditive(compOpts.period),
    fetchCallSilence(compOpts.period.to),
  ]));

  // «Товарные группы» с группировкой по отделу/филиалу (баг 22.12): строки «группа × отдел» (см. byProductGroups.ts).
  // Обогащения ниже, ключённые по id ТОВАРНОЙ ГРУППЫ (объекты, клиенты, купившие), для таких строк дают «—»:
  // объекты — сами (id «группа@@отдел» в их карте нет → null), клиентские — обнуляются явно в блоке клиентов.
  const pgSplit = reportSlug === 'by-product-groups' && splitByTeam === true;

  if (reportSlug === 'by-managers') {
    [currentRows, compRows] = await prof.time('base', () => Promise.all([
      fetchByManagers({ ...opts, productGroupMode, productGroupId, productGroupIds, sourceFilter, onlyMetricIds,
        ...(batch ? { batch, onBatchMeta: (m) => { batchMeta = { size: m.size, useZombies: m.useZombies, deals: m.dealIds.length, managers: m.managersCovered, zombies: m.zombieCount }; } } : {}) }),
      batch
        ? Promise.resolve([] as ReportRow[])
        : fetchByManagers({ ...compOpts, productGroupMode, productGroupId, productGroupIds, sourceFilter, onlyMetricIds }),
    ]));
  } else if (reportSlug === 'by-product-groups') {
    [currentRows, compRows] = await prof.time('base', () => Promise.all([
      fetchByProductGroups({ period: opts.period, dealScope, clientType, productGroupMode, productGroupIds, managerId, departmentIds, createdTimeFilter, firstTouchFilter, dealFilters, onlyMetricIds, splitByTeam: pgSplit }),
      fetchByProductGroups({ period: compOpts.period, dealScope, clientType, productGroupMode, productGroupIds, managerId, departmentIds, createdTimeFilter, firstTouchFilter, dealFilters, onlyMetricIds, splitByTeam: pgSplit }),
    ]));
  } else if (reportSlug === 'by-sources') {
    [currentRows, compRows] = await prof.time('base', () => Promise.all([
      fetchBySources({ period: opts.period, onlyMetricIds, dealScope, clientType, sourceDimension, sourceFilter, createdTimeFilter, firstTouchFilter, dealFilters, departmentIds, teamId: srcTeamId, splitByTeam: splitByTeam === true, splitByAttr: parseSourceAttrKey(splitByAttr) ?? undefined }),
      fetchBySources({ period: compOpts.period, onlyMetricIds, dealScope, clientType, sourceDimension, sourceFilter, createdTimeFilter, firstTouchFilter, dealFilters, departmentIds, teamId: srcTeamId, splitByTeam: splitByTeam === true, splitByAttr: parseSourceAttrKey(splitByAttr) ?? undefined }),
    ]));
  } else if (reportSlug === 'by-clients') {
    // Четвёртая стартовая сущность (задача 10.08): строка = клиент.
    // Не больше одного такого расчёта одновременно на весь процесс (зависание прода 24.12) — остальные ждут.
    [currentRows, compRows] = await prof.time('base', () => byClientsQueue(() => Promise.all([
      fetchByClients({ period: opts.period, dealScope, clientType, departmentIds, productGroupMode, productGroupIds, createdTimeFilter, firstTouchFilter, dealFilters, onlyMetricIds }),
      fetchByClients({ period: compOpts.period, dealScope, clientType, departmentIds, productGroupMode, productGroupIds, createdTimeFilter, firstTouchFilter, dealFilters, onlyMetricIds }),
    ])));
  } else if (reportSlug === 'by-deal-buckets' || reportSlug === 'by-amount-buckets') {
    // Пятое измерение (конструктор графиков, задача 18.08): строка = корзина по
    // ПОЛЮ сделки из реестра X_FIELDS (сумма, час/день недели/неделя/месяц
    // создания, месяц продажи). Все метрики каталога и фильтры — per-корзина.
    // 'by-amount-buckets' — алиас первой итерации (сохранённые графики того дня).
    const xField = reportSlug === 'by-amount-buckets' ? 'amount'
      : (typeof body.bucketField === 'string' ? body.bucketField : 'amount');
    [currentRows, compRows] = await prof.time('base', () => Promise.all([
      fetchByDealBuckets({ xField, period: opts.period, dealScope, clientType, departmentIds, productGroupMode, productGroupIds, managerId, createdTimeFilter, firstTouchFilter, dealFilters }),
      fetchByDealBuckets({ xField, period: compOpts.period, dealScope, clientType, departmentIds, productGroupMode, productGroupIds, managerId, createdTimeFilter, firstTouchFilter, dealFilters }),
    ]));
  } else if (RESPONSE_SLUGS.includes(reportSlug)) {
    // «Ответы на запросы» по методике Панели снабжения (решение владельца 14.10):
    // строка = снабженец (или категория — проект снабжения), расчёт — lib/supplyPanel
    // над снимком панели. «Итого» и подытоги регионов/департаментов — срезы панели.
    try {
      const by = reportSlug === RESPONSE_SLUG ? 'user' : 'group';
      const [cur, comp] = await prof.time('base', () => Promise.all([
        fetchRequestResponse(opts.period, by),
        fetchRequestResponse(compOpts.period, by),
      ]));
      currentRows = cur.rows;
      compRows = comp.rows;
      responseGrand = { cur: cur.grand, comp: comp.grand, groups: { cur: cur.groups, comp: comp.groups } };
    } catch (e) {
      if (e instanceof NoSnapshotError) return NextResponse.json({ error: e.message }, { status: 503 });
      console.error('[reports/run requests-response]', (e as Error).message ?? e);
      return NextResponse.json({ error: 'Не удалось посчитать «Ответы на запросы»' }, { status: 502 });
    }
  } else if (REALIZATION_SLUGS.includes(reportSlug)) {
    // «Сводка по логистам» / «Регионы» (задача #8126): строки = логисты (группа —
    // регион) или регионы, по данным заявок 1С; формулы — buildSummary.
    try {
      const by = reportSlug === REGIONS_SLUG ? 'region' : 'logist';
      const [cur, comp] = await prof.time('base', () => Promise.all([fetchLogistReport(opts.period, by), fetchLogistReport(compOpts.period, by)]));
      currentRows = cur.rows;
      compRows = comp.rows;
      logistGrand = { cur: cur.grand, comp: comp.grand };
    } catch (e) {
      console.error('[reports/run realizations]', (e as Error).message ?? e);
      return NextResponse.json({ error: 'Не удалось получить заявки из 1С для сводки логистов' }, { status: 502 });
    }
  }


  // Дрилл «значение × отдел» → разбивка по менеджерам: только менеджеры этого отдела.
  if (srcTeamId && reportSlug === 'by-managers') {
    currentRows = currentRows.filter(r => (r.teamId ?? '__no_team__') === srcTeamId);
    compRows = compRows.filter(r => (r.teamId ?? '__no_team__') === srcTeamId);
  }
  currentRows = filterScopedRows(currentRows);
  compRows = filterScopedRows(compRows);
  // Строки «только в прошлом периоде» (баг 22.12: «Итого · Пред.» ≠ сумме отделов) — ДО обогащений: звонки, планы
  // и прочие дорисовки по id строки лягут и в них. «По клиентам» — нет: тысячи прошлогодних клиентов без сделок
  // утопили бы таблицу (там «Итого» и так из общего итога движка). «Ответы»/«Реализации» — подытоги из своих срезов.
  // Только по флагу запроса: его шлют таблица отчёта и дрилл (SalesReportPage, DrilldownDrawer). Снимки Задачника,
  // ряды графиков и конструктор берут строки как раньше — им нулевые строки исказили бы средние отдела.
  if (body.compOnlyRows === true && COMP_ONLY_SLUGS.has(reportSlug)) currentRows = addComparisonOnlyRows(currentRows, compRows, allMetrics);

  // Плановые метрики (план месяца/дневной/на текущий день/неделю, план периода,
  // факты фиксированных окон) — общий движок features/reports/engine/planMetrics.ts:
  // тот же код зовёт конструктор «Мой отчёт» (/api/my-report), чтобы его блок
  // метрик совпадал с основным отчётом (инцидент 07.09: в конструкторе планы были 0 —
  // строки fetchByManagers план-метрик не содержат, их дорисовывал только этот роут).
  // В режиме пачек планы не дорисовываем: план привязан к календарю (месяц, рабочие
  // дни), а у пачки из N сделок календарного окна нет. Иначе в таблице оказались бы
  // числа за выбранный период рядом с фактами по пачке — молча несопоставимые.
  ({ current: currentRows, comparison: compRows } = await prof.time('plans', () => enrichPlanMetrics({
    withDeps,
    isManagersReport: reportSlug === 'by-managers' && !batch,
    mskTodayStr,
    current: { rows: currentRows, fromStr: periodFromStr, toStr: periodToStr },
    comparison: { rows: compRows, fromStr: compPeriodFromStr, toStr: compPeriodToStr },
    departmentIds,
    accountType,
    commonDealFilters,
  })));
  currentRows = filterScopedRows(currentRows);
  compRows = filterScopedRows(compRows);

  // ── Второй параллельный старт (задача 08.12): блоки, которым нужен состав строк —
  // id менеджеров после планов и среза. Ниже строки только дополняются метриками
  // (.map), состав и порядок не меняются, поэтому id можно взять уже здесь, а
  // применить результаты на прежних местах — числа те же, что при последовательном счёте.
  const curRowIds = currentRows.map(r => r.dimensionId);
  const compRowIds = compRows.map(r => r.dimensionId);
  const objectMetricIds = new Set<string>(OBJECT_METRIC_IDS);
  const hasObjectMetric = withDeps.some(m => objectMetricIds.has(m.id));
  const objectsP = early(hasObjectMetric && (reportSlug === 'by-managers' || reportSlug === 'by-product-groups'), 'objects', async () => {
    const dim: ObjectDim = reportSlug === 'by-managers'
      ? { kind: 'managers' }
      : { kind: 'product_groups', mode: productGroupMode };
    // По менеджерам срез уже «зашит» в состав строк — берём их id. По товарным
    // группам строка от менеджера не зависит, поэтому отдел/менеджер отчёта
    // резолвим в список id (иначе метрика игнорировала бы фильтр отдела).
    const scopeCur = reportSlug === 'by-managers' ? curRowIds : await resolveObjectScopeManagers(departmentIds, managerId);
    const scopeComp = reportSlug === 'by-managers' ? compRowIds : scopeCur;
    return Promise.all([
      fetchObjectMetrics({ dim, period: opts.period, managerIds: scopeCur, common: commonDealFilters }),
      compRows.length > 0
        ? fetchObjectMetrics({ dim, period: compOpts.period, managerIds: scopeComp, common: commonDealFilters })
        : Promise.resolve(new Map<string, ObjectAgg>()),
    ]);
  });
  const priceSpeedIds = [
    'price_reached_primary', 'price_reached_repeat',
    'price_denom_primary', 'price_denom_repeat',
    'price_speed_median_hours', 'price_speed_median_hours_repeat', 'price_speed_median_hours_all',
  ];
  const hasPriceSpeedMetric = withDeps.some(m => priceSpeedIds.includes(m.id));
  // Скоуп «Итого» скорости цены — менеджеры, уже прошедшие фильтры отчёта (как у медиан звонков).
  const priceSpeedP = early(hasPriceSpeedMetric && byMgrReport, 'price_speed', () => Promise.all([
    fetchPriceSpeed(opts.period, commonDealFilters, curRowIds),
    fetchPriceSpeed(compOpts.period, commonDealFilters, compRowIds),
  ]));
  // Медианы звонков: «Итого» — ТОЛЬКО по видимой совокупности (менеджеры, прошедшие фильтры
  // отчёта: отдел/тип аккаунтов уже применены к строкам), а не по всей компании (задача 10.07, п.7).
  const callsLateP = early(hasCallsMetric && byMgrReport, 'calls', () => Promise.all([
    fetchCallsBaseMetrics(opts.period, curRowIds),
    fetchTouchAndFirstCallMedians(opts.period, curRowIds),
    fetchCallsBaseMetrics(compOpts.period, compRowIds),
    fetchTouchAndFirstCallMedians(compOpts.period, compRowIds),
  ]));
  const clientDimension: ClientMetricsDimension | null =
    reportSlug === 'by-managers' ? 'manager'
    : reportSlug === 'by-product-groups' ? 'product-group'
    : reportSlug === 'by-clients' ? 'client' : null;
  // Гейт по ВСЕМ клиентским спискам, не только базовому: «Кол-во купивших клиентов»
  // (CLIENT_BUYERS) и доли (CLIENT_SHARE) живут в отдельных списках, и отчёт с
  // ЕДИНСТВЕННОЙ такой метрикой раньше пропускал весь блок — прочерки во всех
  // строках (баг-репорт владельца 17.08, «Товарные группы — Частота»).
  const anyClientMetric = withDeps.some(m =>
    (CLIENT_METRIC_IDS as readonly string[]).includes(m.id)
    || (CLIENT_SHARE_METRIC_IDS as readonly string[]).includes(m.id)
    || (CLIENT_BUYERS_METRIC_IDS as readonly string[]).includes(m.id));
  const clientsCtx = clientDimension && anyClientMetric ? (() => {
    // Для менеджеров ограничиваем движок теми, кто реально в отчёте (фильтры
    // отделов/типа аккаунта уже применены к строкам) — тогда «Итого» движка
    // совпадёт с тем, что видит человек. Для товарных групп список менеджеров
    // вывести неоткуда, поэтому отдаём фильтр отделов и движок резолвит сам.
    const byMgr = clientDimension === 'manager';
    const common = {
      dimension: clientDimension!, dealScope, clientType, productGroupMode,
      createdTimeFilter, firstTouchFilter, dealFilters,
      ...(byMgr ? {} : { departmentIds }),
    };
    const curOpts = {
      ...common, period: opts.period,
      ...(byMgr ? { managerIds: curRowIds.filter(id => /^\d+$/.test(id)) } : {}),
    };
    const compOptsClients = {
      ...common, period: compOpts.period,
      ...(byMgr ? { managerIds: compRowIds.filter(id => /^\d+$/.test(id)) } : {}),
    };
    // Медианные времена — своя популяция (интервалы между заказами, а не сделки),
    // поэтому отдельный запрос и зовём его только когда такие метрики запрошены:
    // он проходит по всей истории клиентов периода и заметно тяжелее.
    const needTime = withDeps.some(m => (CLIENT_TIME_METRIC_IDS as readonly string[]).includes(m.id));
    // Обзвон — третий запрос со своей популяцией (обязанности, а не сделки).
    const needFollowup = withDeps.some(m => (CLIENT_FOLLOWUP_METRIC_IDS as readonly string[]).includes(m.id));
    const needCohort = withDeps.some(m => (CLIENT_COHORT_METRIC_IDS as readonly string[]).includes(m.id));
    const needActive = withDeps.some(m => (CLIENT_ACTIVE_METRIC_IDS as readonly string[]).includes(m.id));
    return { curOpts, compOptsClients, needTime, needFollowup, needCohort, needActive };
  })() : null;
  const clientsP = early(!!clientsCtx, 'clients', () => {
    const { curOpts, compOptsClients, needTime, needFollowup, needCohort, needActive } = clientsCtx!;
    return Promise.all([
      fetchClientMetrics(curOpts),
      fetchClientMetrics(compOptsClients),
      needTime ? fetchClientTimeMetrics(curOpts) : Promise.resolve(null),
      needTime ? fetchClientTimeMetrics(compOptsClients) : Promise.resolve(null),
      needFollowup ? fetchClientFollowupMetrics(curOpts) : Promise.resolve(null),
      needFollowup ? fetchClientFollowupMetrics(compOptsClients) : Promise.resolve(null),
      needCohort ? fetchClientCohortMetrics(curOpts) : Promise.resolve(null),
      needCohort ? fetchClientCohortMetrics(compOptsClients) : Promise.resolve(null),
      needActive ? fetchActiveClients(curOpts) : Promise.resolve(null),
      needActive ? fetchActiveClients(compOptsClients) : Promise.resolve(null),
    ]);
  });
  // «Купившие клиенты» по товарным группам — свой запрос (см. блок клиентов ниже).
  const groupBuyersP = early(!!clientsCtx && reportSlug === 'by-product-groups'
    && withDeps.some(m => (CLIENT_BUYERS_METRIC_IDS as readonly string[]).includes(m.id)), 'clients',
    () => Promise.all([fetchGroupBuyers(clientsCtx!.curOpts), fetchGroupBuyers(clientsCtx!.compOptsClients)]));

  // Метрики объектов (задача владельца 21.09): «Объектов», «Новых объектов»,
  // «Вернулись на объект», «% возвратов», «Средний чек на объект», «Отгрузок на
  // объект», «Дисциплина адреса». Адреса живут в СИСТЕМНОЙ базе (кэш Битрикса),
  // сделки — в SA; кросс-базного джойна быть не может, поэтому значения
  // дорисовываются инжектором — тот же приём, что у планов и «Дел и задач».
  // Разрезы: менеджеры и товарные группы (в остальных ключи просто не появятся,
  // и ячейка честно пустая). «По периодам» — свой роут, там инжектор свой.
  let objectGrandTotals: { cur?: ObjectAgg; comp?: ObjectAgg } | null = null;

  if (hasObjectMetric && (reportSlug === 'by-managers' || reportSlug === 'by-product-groups')) {
    try {
      // Расчёт стартовал раньше (objectsP); его ошибка — здесь, в том же catch.
      const [curObj, compObj] = await objectsP!;
      objectGrandTotals = { cur: curObj.get(OBJECTS_GRAND_TOTAL_KEY), comp: compObj.get(OBJECTS_GRAND_TOTAL_KEY) };

      const applyObjects = (rows: ReportRow[], agg: Map<string, ObjectAgg>): ReportRow[] =>
        rows.map(row => ({ ...row, metrics: { ...row.metrics, ...objectMetricValues(agg.get(row.dimensionId)) } }));
      currentRows = applyObjects(currentRows, curObj);
      compRows = applyObjects(compRows, compObj);
    } catch (err) {
      console.error('[objectMetrics] не посчитались:', err instanceof Error ? err.message : err);
    }
  }

  // Метрики активности менеджеров «Дней в работе» / «% выхода» / «Сделок/день» —
  // спека 09.07+допы (задача 10.07, см. features/reports/engine/managerActivity.ts).
  // Смысл только в разрезе менеджеров — инжектим ТОЛЬКО в by-managers; для
  // by-product-groups/by-sources ключи просто не появляются в row.metrics, и
  // computeCalculated по цепочке зависимостей отдаёт null (это и есть «верни null»).

  if (hasActivityMetric && reportSlug === 'by-managers') {
    const [curActivity, curCalDays, compActivity, compCalDays] = await activityP!;

    const enrichActivity = (
      row: ReportRow,
      activity: Awaited<ReturnType<typeof fetchManagerActivity>>,
      calendarDays: number | null,
    ): ReportRow => {
      const a = activity?.get(row.dimensionId);
      return {
        ...row,
        metrics: {
          ...row.metrics,
          // null только если ВЕСЬ период раньше старта сбора deal_events (03.04.2026,
          // см. DEAL_EVENTS_DATA_START) — иначе 0 для менеджеров без рабочих дней.
          manager_worked_days_count: activity ? (a?.workedDays ?? 0) : null,
          manager_primary_deals_activity: activity ? (a?.primaryDealsForActivity ?? 0) : null,
          manager_period_calendar_days: calendarDays,
        },
      };
    };
    currentRows = currentRows.map(r => enrichActivity(r, curActivity, curCalDays));
    compRows = compRows.map(r => enrichActivity(r, compActivity, compCalDays));
  }

  // «Дела и задачи» (задача #5589) — больше НЕ инжектится здесь: значения
  // теперь приходят прямо из fetchByManagers() (features/reports/engine/
  // byManagers.ts), через тот же aggregate()/scopeIndependentIds путь, что и
  // stage_now_*/ППП/ППО (хотфикс диагноза Маркуса — снимок по manager_id без
  // funnel_id ронял строку менеджера, если пилюля dealScope резала все его
  // сделки). См. dealsActivities.ts и byManagers.ts.

  // ── Метрика «Рейтинг» (manager_rating, миграция 108; задача владельца 30.07) ──
  // metric_type='external': значение не считается SQL-агрегатом, а приходит из
  // движка рейтинга (features/manager-card/engine/ratings.ts) — перцентильный
  // скоринг по осям ШАБЛОНА карточки требует пула всех менеджеров, поэтому
  // инъекция здесь, как у plan_*/activity-метрик, и только для «по менеджерам».
  // Оси/веса берутся из шаблона 'manager' — то же число, что в ЛК менеджера.
  if (withDeps.some(m => m.id === 'manager_rating') && reportSlug === 'by-managers') {
    const [curRatings, compRatings] = await ratingP!;
    const enrichRating = (row: ReportRow, ratings: Map<string, number | null>): ReportRow => ({
      ...row,
      metrics: { ...row.metrics, manager_rating: ratings.get(row.dimensionId) ?? null },
    });
    currentRows = currentRows.map(r => enrichRating(r, curRatings));
    compRows = compRows.map(r => enrichRating(r, compRatings));
  }

  // «Доля прозвона броней / подтв. броней на след. рабочий день» (задача Иосифа 17.07,
  // migrations/104) — служебные числители/знаменатели, видимые метрики — calculated
  // num/denom*100. Смысл только у менеджеров (звонок атрибутируется сделке менеджера) —
  // инжектим ТОЛЬКО в by-managers, как activity/stageConv выше.

  if (hasBookingCallMetric && reportSlug === 'by-managers') {
    const [curBooking, compBooking] = await bookingP!;

    const enrichBooking = (row: ReportRow, booking: Awaited<ReturnType<typeof fetchBookingCallRate>>): ReportRow => {
      // null (весь период раньше старта звонков) → метрики null по цепочке зависимостей.
      if (!booking) return row;
      const b = booking.get(row.dimensionId);
      return {
        ...row,
        metrics: {
          ...row.metrics,
          booking_call_reserved_denom: b?.reservedDenom ?? 0,
          booking_call_reserved_num: b?.reservedNum ?? 0,
          booking_call_confirmed_denom: b?.confirmedDenom ?? 0,
          booking_call_confirmed_num: b?.confirmedNum ?? 0,
        },
      };
    };
    currentRows = currentRows.map(r => enrichBooking(r, curBooking));
    compRows = compRows.map(r => enrichBooking(r, compBooking));
  }

  // Матрица CR по основному пути ЧЛ+ЮЛ (задача 2, migrations/064) — «Новая → Взял в
  // работу → ... → Отгрузка» + «X → Отказ». Смысл только в разрезе менеджеров
  // (deal_events.manager_id атрибутирует переход) — инжектим ТОЛЬКО в by-managers,
  // как и manager-activity выше; для by-product-groups/by-sources ключи просто
  // отсутствуют → computeCalculated по цепочке зависимостей отдаёт null.

  if (hasStageConversionMetric && reportSlug === 'by-managers') {
    const [curConv, compConv] = await stageConvP!;

    const enrichStageConv = (
      row: ReportRow,
      conv: Map<string, StageConversionRow> | null,
    ): ReportRow => {
      const c = conv?.get(row.dimensionId);
      const metrics: Record<string, number | null> = {};
      for (const pair of STAGE_PAIRS) {
        const denomId = `stage_${pair.from}_denom`;
        const numId = `stage_${pair.id}_num`;
        // null только если ВЕСЬ период раньше DEAL_EVENTS_DATA_START — иначе 0 для
        // менеджеров без сделок в этой стадии за период (честный ноль, не «нет данных»).
        metrics[denomId] = conv ? (c?.denom[pair.from] ?? 0) : null;
        metrics[numId] = conv ? (c?.num[pair.id] ?? 0) : null;
      }
      return { ...row, metrics: { ...row.metrics, ...metrics } };
    };
    currentRows = currentRows.map(r => enrichStageConv(r, curConv));
    compRows = compRows.map(r => enrichStageConv(r, compConv));
  }

  // CR «Есть цена дешевле» → Бронь/Продажа/Отказ (задача 1, migrations/064) —
  // тот же гейт (только by-managers), тот же приём «null только если весь период
  // раньше старта сбора deal_events».

  if (hasPriceObjectionMetric && reportSlug === 'by-managers') {
    const [curPO, compPO] = await priceObjectionP!;

    const enrichPriceObjection = (
      row: ReportRow,
      po: Awaited<ReturnType<typeof fetchPriceObjectionConversion>>,
    ): ReportRow => {
      const p = po?.get(row.dimensionId);
      return {
        ...row,
        metrics: {
          ...row.metrics,
          stage_price_lower_denom_primary: po ? (p?.denomPrimary ?? 0) : null,
          stage_price_lower_denom_repeat: po ? (p?.denomRepeat ?? 0) : null,
          stage_price_lower_to_reservation_num_primary: po ? (p?.numReservationPrimary ?? 0) : null,
          stage_price_lower_to_reservation_num_repeat: po ? (p?.numReservationRepeat ?? 0) : null,
          stage_price_lower_to_sale_num_primary: po ? (p?.numSalePrimary ?? 0) : null,
          stage_price_lower_to_sale_num_repeat: po ? (p?.numSaleRepeat ?? 0) : null,
          stage_price_lower_to_shipment_num_primary: po ? (p?.numShipmentPrimary ?? 0) : null,
          stage_price_lower_to_shipment_num_repeat: po ? (p?.numShipmentRepeat ?? 0) : null,
          stage_price_lower_to_lost_num_primary: po ? (p?.numLostPrimary ?? 0) : null,
          stage_price_lower_to_lost_num_repeat: po ? (p?.numLostRepeat ?? 0) : null,
        },
      };
    };
    currentRows = currentRows.map(r => enrichPriceObjection(r, curPO));
    compRows = compRows.map(r => enrichPriceObjection(r, compPO));
  }

  // «Скорость озвучивания цены» (задача владельца 01.09, миграции 196/197):
  // CR Сделка → Цена озвучена (calculated поверх скрытых счётчиков) + медиана
  // часов до цены (прямые external). Когорта — сделки, созданные в периоде;
  // разметка стадий — stage_price_markup («Настройки → Цена: разметка стадий»);
  // «Спорно» исключает сделку из расчёта целиком. Тот же гейт (by-managers,
  // null только когда весь период раньше старта deal_events).
  let priceSpeedGrandTotals: { cur?: PriceSpeedRow; comp?: PriceSpeedRow } | null = null;

  if (hasPriceSpeedMetric && reportSlug === 'by-managers') {
    const [curPS, compPS] = await priceSpeedP!;
    priceSpeedGrandTotals = {
      cur: curPS?.get(GRAND_TOTAL_KEY),
      comp: compPS?.get(GRAND_TOTAL_KEY),
    };

    const round1ps = (n: number) => Math.round(n * 10) / 10;
    const enrichPriceSpeed = (
      row: ReportRow,
      ps: Awaited<ReturnType<typeof fetchPriceSpeed>>,
    ): ReportRow => {
      const p = ps?.get(row.dimensionId);
      return {
        ...row,
        metrics: {
          ...row.metrics,
          price_reached_primary: ps ? (p?.reachedPrimary ?? 0) : null,
          price_reached_repeat: ps ? (p?.reachedRepeat ?? 0) : null,
          price_denom_primary: ps ? (p?.denomPrimary ?? 0) : null,
          price_denom_repeat: ps ? (p?.denomRepeat ?? 0) : null,
          price_speed_median_hours: ps ? round1ps(p?.medianHours.primary ?? 0) : null,
          price_speed_median_hours_repeat: ps ? round1ps(p?.medianHours.repeat ?? 0) : null,
          price_speed_median_hours_all: ps ? round1ps(p?.medianHours.all ?? 0) : null,
        },
      };
    };
    currentRows = currentRows.map(r => enrichPriceSpeed(r, curPS));
    compRows = compRows.map(r => enrichPriceSpeed(r, compPS));
  }

  // «Кол-во сделок в стадии X» за период (задача 28.07, migrations/107) — потоковая
  // пара к снимкам «Стадии (сейчас)»: впервые вошедшие в стадию в периоде, тройки
  // перв./повт./все. Тот же гейт (только by-managers) и тот же приём «null только
  // если весь период раньше старта сбора deal_events».
  if (hasStageEnteredMetric && reportSlug === 'by-managers') {
    const [curSE, compSE] = await stageEnteredP!;

    const enrichStageEntered = (
      row: ReportRow,
      se: Awaited<ReturnType<typeof fetchStageEntered>>,
    ): ReportRow => {
      const s = se?.get(row.dimensionId);
      const metrics: Record<string, number | null> = {};
      for (const grp of STAGE_ENTERED_GROUP_KEYS) {
        const ids = stageEnteredMetricIds(grp);
        const c = s?.[grp];
        metrics[ids.primary] = se ? (c?.primary ?? 0) : null;
        metrics[ids.repeat] = se ? (c?.repeat ?? 0) : null;
        metrics[ids.all] = se ? ((c?.primary ?? 0) + (c?.repeat ?? 0)) : null;
      }
      return { ...row, metrics: { ...row.metrics, ...metrics } };
    };
    currentRows = currentRows.map(r => enrichStageEntered(r, curSE));
    compRows = compRows.map(r => enrichStageEntered(r, compSE));
  }

  // «CR Созвонился → Продажа» (задача 28.07, migrations/107) — калька с блока
  // priceObjection выше: только by-managers, null только если весь период раньше
  // старта сбора deal_events.
  if (hasCalledConversionMetric && reportSlug === 'by-managers') {
    const [curCC, compCC] = await calledConvP!;

    const enrichCalledConversion = (
      row: ReportRow,
      cc: Awaited<ReturnType<typeof fetchCalledConversion>>,
    ): ReportRow => {
      const c = cc?.get(row.dimensionId);
      return {
        ...row,
        metrics: {
          ...row.metrics,
          stage_called_denom_primary: cc ? (c?.denomPrimary ?? 0) : null,
          stage_called_denom_repeat: cc ? (c?.denomRepeat ?? 0) : null,
          stage_called_to_sale_num_primary: cc ? (c?.numSalePrimary ?? 0) : null,
          stage_called_to_sale_num_repeat: cc ? (c?.numSaleRepeat ?? 0) : null,
        },
      };
    };
    currentRows = currentRows.map(r => enrichCalledConversion(r, curCC));
    compRows = compRows.map(r => enrichCalledConversion(r, compCC));
  }

  // КОЛСТАТ — метрики каталога «Звонки» (va.calls, задача 10.07, owners-inbox) —
  // тот же гейт, что и активность/конверсии стадий выше: только by-managers
  // (атрибуция звонковых метрик — calls.manager_id, сделочных — d.current_manager_id,
  // обе — менеджерские измерения, для by-product-groups/by-sources ключи просто
  // отсутствуют → computeCalculated по цепочке зависимостей отдаёт null).

  if (hasCallsMetric && reportSlug === 'by-managers') {
    // Скоуп «Итого» медианных метрик (задача 10.07, п.7) — менеджеры строк (callsLateP).
    const [[curBase, curTouch, compBase, compTouch], [curAdditive, curSilence, compAdditive, compSilence]] = await Promise.all([callsLateP!, callsEarlyP!]);

    callsMedianGrandTotals = {
      curBase: curBase?.get(GRAND_TOTAL_KEY), compBase: compBase?.get(GRAND_TOTAL_KEY),
      curTouch: curTouch?.get(GRAND_TOTAL_KEY), compTouch: compTouch?.get(GRAND_TOTAL_KEY),
    };

    const round1 = (n: number) => Math.round(n * 10) / 10;
    const zeroBucket: Bucket = { primary: 0, repeat: 0, all: 0 };
    // «Сирота» (звонок без своей sa.deals) = rollup «(все)» минус перв. минус повт. —
    // rollup строится ТЕМ ЖЕ GROUP BY, что и перв./повт. (GROUPING SETS), поэтому
    // равенство all = primary + repeat + orphan точное. НО: округляем primary/repeat
    // ДО вычитания (round1) — иначе плавающая ошибка деления duration_seconds/60
    // (перв./повт. — уже округлённые видимые значения, orphan вычисляется из НИХ ЖЕ)
    // даёт мусор вида 7.1e-15, а evalFormula (calculated.ts) не понимает
    // экспоненциальную запись в подставленном числе → формула «(все)» молча
    // становится null (живая проверка 10.07 поймала это на реальных цифрах).
    const orphanOf = (b: Bucket) => round1(b.all) - round1(b.primary) - round1(b.repeat);

    const enrichCalls = (
      row: ReportRow,
      base: Map<string, CallsBaseRow> | null,
      additive: Map<string, DealCallAdditiveRow> | null,
      touch: Map<string, TouchAndFirstCallRow> | null,
      silence: Map<string, Bucket> | null,
    ): ReportRow => {
      const b = base?.get(row.dimensionId);
      const bb: CallsBaseRow = b ?? {
        count: zeroBucket, outDurationMin: zeroBucket, inDurationMin: zeroBucket,
        completedDurationSumMin: zeroBucket, completedCount: zeroBucket, medianDurationMin: zeroBucket,
        outboundCount: zeroBucket, missedOutboundCount: zeroBucket,
        outLinkedCount: zeroBucket, inLinkedCount: zeroBucket,
      };
      const a = additive?.get(row.dimensionId);
      const aa: DealCallAdditiveRow = a ?? { dealsNoCalls: zeroBucket, dealsWithReservation: zeroBucket, callsBeforeReservationSum: zeroBucket };
      const t = touch?.get(row.dimensionId);
      const tt: TouchAndFirstCallRow = t ?? { medianTouchMinutes: zeroBucket, medianFirstCallDurationMin: zeroBucket };
      const ss = silence?.get(row.dimensionId) ?? zeroBucket;

      const metrics: Record<string, number | null> = {
        // 1. Кол-во звонков — прямые external (сумма — корректно бьётся в «Итого»)
        calls_count: base ? bb.count.primary : null,
        calls_count_repeat: base ? bb.count.repeat : null,
        calls_count_all: base ? bb.count.all : null,
        // Кол-во исходящих/входящих ТОЛЬКО со связью со сделкой (задача 31.07);
        // «(все)» = перв.+повт. (сирот нет по определению).
        calls_outgoing_count: base ? bb.outLinkedCount.primary : null,
        calls_outgoing_count_repeat: base ? bb.outLinkedCount.repeat : null,
        calls_outgoing_count_all: base ? bb.outLinkedCount.all : null,
        calls_incoming_count: base ? bb.inLinkedCount.primary : null,
        calls_incoming_count_repeat: base ? bb.inLinkedCount.repeat : null,
        calls_incoming_count_all: base ? bb.inLinkedCount.all : null,
        // 2/3. Длительность исходящих/входящих, мин — прямые external
        calls_duration_out: base ? round1(bb.outDurationMin.primary) : null,
        calls_duration_out_repeat: base ? round1(bb.outDurationMin.repeat) : null,
        calls_duration_out_all: base ? round1(bb.outDurationMin.all) : null,
        calls_duration_in: base ? round1(bb.inDurationMin.primary) : null,
        calls_duration_in_repeat: base ? round1(bb.inDurationMin.repeat) : null,
        calls_duration_in_all: base ? round1(bb.inDurationMin.all) : null,
        // Служебные (числитель/знаменатель средней длительности, метрика 4) — сумма,
        // корректно бьётся в «Итого» → «(все)» пересчитывается из сумм, а не как
        // среднее двух средних. round1 ОБЯЗАТЕЛЕН и здесь (не только на видимых) —
        // без него orphan = all-primary-repeat даёт плавающий мусор вида 7.1e-15
        // (деление duration_seconds/60), а evalFormula (calculated.ts) не понимает
        // экспоненциальную запись в подставленном числе → вся формула «(все)» молча
        // становится null. Живая проверка 10.07 поймала это на реальных цифрах.
        calls_completed_duration_sum: base ? round1(bb.completedDurationSumMin.primary) : null,
        calls_completed_duration_sum_repeat: base ? round1(bb.completedDurationSumMin.repeat) : null,
        calls_completed_duration_sum_orphan: base ? round1(orphanOf(bb.completedDurationSumMin)) : null,
        calls_completed_count: base ? bb.completedCount.primary : null,
        calls_completed_count_repeat: base ? bb.completedCount.repeat : null,
        calls_completed_count_orphan: base ? orphanOf(bb.completedCount) : null,
        // 5. Медианная длительность — прямая (percentile_cont), не суммируется в «Итого»
        calls_median_duration: base ? round1(bb.medianDurationMin.primary) : null,
        calls_median_duration_repeat: base ? round1(bb.medianDurationMin.repeat) : null,
        calls_median_duration_all: base ? round1(bb.medianDurationMin.all) : null,
        // Служебные (недозвоны, метрика 9) — сумма
        calls_missed_outbound: base ? bb.missedOutboundCount.primary : null,
        calls_missed_outbound_repeat: base ? bb.missedOutboundCount.repeat : null,
        calls_missed_outbound_orphan: base ? orphanOf(bb.missedOutboundCount) : null,
        calls_outbound_total: base ? bb.outboundCount.primary : null,
        calls_outbound_total_repeat: base ? bb.outboundCount.repeat : null,
        calls_outbound_total_orphan: base ? orphanOf(bb.outboundCount) : null,
        // 6. Длительность первого разговора сделки (медиана) — прямая, не суммируется
        calls_first_call_duration_median: touch ? round1(tt.medianFirstCallDurationMin.primary) : null,
        calls_first_call_duration_median_repeat: touch ? round1(tt.medianFirstCallDurationMin.repeat) : null,
        calls_first_call_duration_median_all: touch ? round1(tt.medianFirstCallDurationMin.all) : null,
        // 7. Скорость первого касания (медиана) — прямая, не суммируется
        calls_touch_speed_median: touch ? round1(tt.medianTouchMinutes.primary) : null,
        calls_touch_speed_median_repeat: touch ? round1(tt.medianTouchMinutes.repeat) : null,
        calls_touch_speed_median_all: touch ? round1(tt.medianTouchMinutes.all) : null,
        // Служебные (звонков до брони, метрика 8) — сумма; у сделки funnel_id
        // резолвится всегда, «сирот» здесь нет
        calls_to_reservation_num: additive ? aa.callsBeforeReservationSum.primary : null,
        calls_to_reservation_num_repeat: additive ? aa.callsBeforeReservationSum.repeat : null,
        calls_to_reservation_denom: additive ? aa.dealsWithReservation.primary : null,
        calls_to_reservation_denom_repeat: additive ? aa.dealsWithReservation.repeat : null,
        // 10. Сделки без звонка — прямая сумма
        calls_deals_no_call: additive ? aa.dealsNoCalls.primary : null,
        calls_deals_no_call_repeat: additive ? aa.dealsNoCalls.repeat : null,
        calls_deals_no_call_all: additive ? aa.dealsNoCalls.all : null,
        // 11. «Тишина» — снимок на period.to (см. fetchCallSilence), прямая сумма
        calls_silence_deals: silence ? ss.primary : null,
        calls_silence_deals_repeat: silence ? ss.repeat : null,
        calls_silence_deals_all: silence ? ss.all : null,
      };
      return { ...row, metrics: { ...row.metrics, ...metrics } };
    };
    currentRows = currentRows.map(r => enrichCalls(r, curBase, curAdditive, curTouch, curSilence));
    compRows = compRows.map(r => enrichCalls(r, compBase, compAdditive, compTouch, compSilence));
  }

  // ── Раздел «Клиенты» (задача владельца 10.08, миграция 171) ────────────────
  // Свой движок, а не конструктор: COUNT(DISTINCT contact_id) нельзя складывать
  // по воронкам, а обычные collected-метрики именно складываются (замер: у
  // #1930 32 клиента превращались в 44). Подробности — в шапке clientMetrics.ts.
  //
  // Поддержаны «по менеджерам» и «по товарным группам» (в последнем сделка
  // привязывается к ОДНОЙ главной группе, как и остальные колонки того отчёта —
  // см. dimExprOf). Разрез источников не поддержан: там строка — не сущность,
  // по которой у сделки есть однозначная привязка.
  let clientGrandTotals: { cur?: Record<string, number | null>; comp?: Record<string, number | null> } | null = null;
  if (clientDimension && anyClientMetric) {
    const { curOpts, compOptsClients, needTime, needFollowup, needCohort, needActive } = clientsCtx!;
    const [curClients, compClients, curTime, compTime, curFollow, compFollow, curCohort, compCohort, curActive, compActive] = await clientsP!;
    const merge = (
      id: string,
      base: Awaited<ReturnType<typeof fetchClientMetrics>>,
      time: Awaited<ReturnType<typeof fetchClientTimeMetrics>> | null,
      follow: Awaited<ReturnType<typeof fetchClientFollowupMetrics>> | null,
      cohort: Awaited<ReturnType<typeof fetchClientCohortMetrics>> | null,
      active: Awaited<ReturnType<typeof fetchActiveClients>> | null,
    ) => ({
      ...clientMetricsToRecord(base.get(id)),
      ...(needTime ? clientTimeMetricsToRecord(time?.get(id)) : {}),
      ...(needFollowup ? clientFollowupToRecord(follow?.get(id)) : {}),
      ...(needCohort ? clientCohortToRecord(cohort?.get(id)) : {}),
      ...(needActive ? clientActiveToRecord(active?.get(id)) : {}),
    });
    currentRows = currentRows.map(r => ({ ...r, metrics: { ...r.metrics, ...merge(r.dimensionId, curClients, curTime, curFollow, curCohort, curActive) } }));
    compRows = compRows.map(r => ({ ...r, metrics: { ...r.metrics, ...merge(r.dimensionId, compClients, compTime, compFollow, compCohort, compActive) } }));
    clientGrandTotals = {
      cur: merge(CLIENTS_GRAND_TOTAL_KEY, curClients, curTime, curFollow, curCohort, curActive),
      comp: merge(CLIENTS_GRAND_TOTAL_KEY, compClients, compTime, compFollow, compCohort, compActive),
    };

    // «Доля клиентов по количеству/сумме» (задача 10.08) — доля строки от итога.
    // Формулой каталога не выражается (формулы не видят итог), поэтому здесь.
    if (withDeps.some(m => (CLIENT_SHARE_METRIC_IDS as readonly string[]).includes(m.id))) {
      const cur = clientGrandTotals.cur!, comp = clientGrandTotals.comp!;
      currentRows = currentRows.map(r => ({ ...r, metrics: { ...r.metrics, ...clientShareOf(r.metrics, cur) } }));
      compRows = compRows.map(r => ({ ...r, metrics: { ...r.metrics, ...clientShareOf(r.metrics, comp) } }));
      clientGrandTotals.cur = { ...cur, client_share_count_pct: 100, client_share_amount_pct: 100 };
      clientGrandTotals.comp = { ...comp, client_share_count_pct: 100, client_share_amount_pct: 100 };
    }

    // «Количество купивших клиентов» (задача 10.08): в отчёте по товарным
    // группам клиент засчитывается КАЖДОЙ группе из позиций сделки; в остальных
    // разрезах совпадает с «Клиенты с отгрузкой» строки.
    if (withDeps.some(m => (CLIENT_BUYERS_METRIC_IDS as readonly string[]).includes(m.id))) {
      if (reportSlug === 'by-product-groups') {
        const [curB, compB] = await groupBuyersP!;
        currentRows = currentRows.map(r => ({ ...r, metrics: { ...r.metrics, group_buyers_count: curB.get(r.dimensionId) ?? 0 } }));
        compRows = compRows.map(r => ({ ...r, metrics: { ...r.metrics, group_buyers_count: compB.get(r.dimensionId) ?? 0 } }));
        clientGrandTotals.cur = { ...clientGrandTotals.cur, group_buyers_count: curB.get(CLIENTS_GRAND_TOTAL_KEY) ?? 0 };
        clientGrandTotals.comp = { ...clientGrandTotals.comp, group_buyers_count: compB.get(CLIENTS_GRAND_TOTAL_KEY) ?? 0 };
      } else {
        const dup = (r: ReportRow) => ({ ...r, metrics: { ...r.metrics, group_buyers_count: r.metrics.all_clients_delivered ?? null } });
        currentRows = currentRows.map(dup);
        compRows = compRows.map(dup);
        clientGrandTotals.cur = { ...clientGrandTotals.cur, group_buyers_count: clientGrandTotals.cur!.all_clients_delivered ?? null };
        clientGrandTotals.comp = { ...clientGrandTotals.comp, group_buyers_count: clientGrandTotals.comp!.all_clients_delivered ?? null };
      }
    }

    // Строки «группа × отдел» (pgSplit): клиентский движок считает по группе целиком, отдела не знает —
    // его число в такой строке было бы числом ВСЕЙ группы (или 0 по промаху ключа). Честно — «—»;
    // «Итого» остаётся из общего итога движка (clientGrandTotals).
    if (pgSplit) {
      const blank = Object.fromEntries(Object.keys(clientGrandTotals.cur ?? {}).map(id => [id, null]));
      currentRows = currentRows.map(r => ({ ...r, metrics: { ...r.metrics, ...blank } }));
      compRows = compRows.map(r => ({ ...r, metrics: { ...r.metrics, ...blank } }));
    }
  }

  // Add calculated metrics to each row (after plan enrichment so plan-dependent metrics work)
  const enrich = (row: ReportRow): ReportRow => ({
    ...row,
    metrics: computeCalculated(row.metrics, calculatedMetrics),
  });
  currentRows = currentRows.map(enrich);
  compRows = compRows.map(enrich);

  // Merge current + comparison by dimensionId
  const compMap = new Map(compRows.map(r => [r.dimensionId, r]));
  const mergedRows = currentRows.map(row => {
    const comp = compMap.get(row.dimensionId);
    const metricIds = Object.keys(row.metrics);
    const deltas: Record<string, { current: number | null; comparison: number | null; delta: number | null; deltaPct: number | null }> = {};
    for (const id of metricIds) {
      deltas[id] = {
        current: row.metrics[id] ?? null,
        comparison: comp?.metrics[id] ?? null,
        ...computeDelta(row.metrics[id] ?? null, comp?.metrics[id] ?? null),
      };
    }
    return { ...row, deltas };
  });

  // Apply grouping
  let grouped = applyGrouping(currentRows, grouping, allMetrics);
  // «Ответы на запросы»: подытог региона/департамента — срез панели, а не сумма строк
  // (средние по событиям, сделка у нескольких снабженцев — одна). У «Категорий» регион
  // и департамент — проекта, срезы панели по снабженцу к ним не подходят: без групп.
  if (responseGrand && (grouping === 'branch' || grouping === 'team')) {
    if (reportSlug !== RESPONSE_SLUG) grouped = currentRows;
    else {
      const kind: 'branch' | 'team' = grouping === 'branch' ? 'branch' : 'team';
      const prefix = kind === 'branch' ? '__branch__' : '__team__';
      const g = responseGrand.groups;
      grouped = grouped.map(row => {
        if (!row.dimensionId.startsWith(prefix)) return row;
        const key = row.dimensionId.slice(prefix.length);
        const cur = g.cur[kind][key] ?? {}, comp = g.comp[kind][key] ?? {};
        const metrics = { ...row.metrics };
        for (const id of RESPONSE_METRIC_IDS) if (id in metrics || id in cur) metrics[id] = cur[id] ?? null;
        const deltas = Object.fromEntries(Object.keys(metrics).map(id => [id, {
          current: metrics[id] ?? null, comparison: comp[id] ?? null, ...computeDelta(metrics[id] ?? null, comp[id] ?? null),
        }]));
        return { ...row, metrics, deltas };
      });
    }
  }

  // Totals: агрегат текущего периода — «как раньше» (сумма collected/external, calculated
  // пересчитан из сумм — см. computeTotals). Баг 09.07 (собрание, п.3/п.6): строка «Итого»
  // в развёрнутом сравнении теряла «Пред.»/Δ/Δ% — потому что comparison-период вообще не
  // агрегировался, значения неоткуда было взять. Чиним симметрично: считаем totals ТЕМ ЖЕ
  // способом (computeTotals) по compRows, затем — тот же computeDelta, что и по строкам.
  // Не-суммируемые метрики (проценты/CR) корректны в обеих колонках одинаково: они не
  // усредняются построчно, а пересчитываются по формуле из суммированных компонентов
  // (см. computeTotals → computeCalculated) — ровно так же для «Тек.» и для «Пред.».
  // «Клиенты» в «Итого» — ТОЛЬКО из общего итога движка, не суммой строк: клиент,
  // купивший у двух менеджеров, в каждой строке свой, а в итоге он один. Подмена
  // делается ДО computeCalculated, чтобы Repeat Rate и доли в «Итого» считались
  // от честных чисел, а не от завышенной суммы.
  const totalsCurrentRaw = { ...computeTotals(currentRows, allMetrics), ...(clientGrandTotals?.cur ?? {}) };
  const totalsCurrent = computeCalculated(totalsCurrentRaw, calculatedMetrics);
  const totalsComparisonRaw = { ...computeTotals(compRows, allMetrics), ...(clientGrandTotals?.comp ?? {}) };
  const totalsComparison = computeCalculated(totalsComparisonRaw, calculatedMetrics);
  const totalIds = new Set([...Object.keys(totalsCurrent), ...Object.keys(totalsComparison)]);
  const totals: Record<string, { current: number | null; comparison: number | null; delta: number | null; deltaPct: number | null }> = {};
  for (const id of totalIds) {
    const current = totalsCurrent[id] ?? null;
    const comparison = totalsComparison[id] ?? null;
    totals[id] = { current, comparison, ...computeDelta(current, comparison) };
  }

  // «Итого» для медианных метрик звонков (задача 10.07, п.7): computeTotals() их
  // сознательно НЕ считает (aggregation_fn='none' — не сумма, а percentile_cont не
  // аддитивен — среднее/сумма построчных медиан была бы математически неверна).
  // Раньше эти 9 id просто отсутствовали в totals (пустая строка «Итого» в UI).
  // Правильное значение — НАСТОЯЩАЯ медиана по ВСЕЙ совокупности звонков/сделок,
  // попавших в отчёт с его фильтрами (отдел/период/скоуп) — уже посчитана одним
  // агрегатным запросом (GROUPING SETS, см. GRAND_TOTAL_KEY в callsMetrics.ts) и
  // передана сюда через callsMedianGrandTotals, без единого дополнительного запроса.
  if (callsMedianGrandTotals) {
    const { curBase, compBase, curTouch, compTouch } = callsMedianGrandTotals;
    const medianTotalDefs: { id: string; bucket: keyof Bucket; cur?: Bucket; comp?: Bucket }[] = [
      { id: 'calls_median_duration',        bucket: 'primary', cur: curBase?.medianDurationMin,  comp: compBase?.medianDurationMin },
      { id: 'calls_median_duration_repeat', bucket: 'repeat',  cur: curBase?.medianDurationMin,  comp: compBase?.medianDurationMin },
      { id: 'calls_median_duration_all',    bucket: 'all',     cur: curBase?.medianDurationMin,  comp: compBase?.medianDurationMin },
      { id: 'calls_touch_speed_median',        bucket: 'primary', cur: curTouch?.medianTouchMinutes, comp: compTouch?.medianTouchMinutes },
      { id: 'calls_touch_speed_median_repeat', bucket: 'repeat',  cur: curTouch?.medianTouchMinutes, comp: compTouch?.medianTouchMinutes },
      { id: 'calls_touch_speed_median_all',    bucket: 'all',     cur: curTouch?.medianTouchMinutes, comp: compTouch?.medianTouchMinutes },
      { id: 'calls_first_call_duration_median',        bucket: 'primary', cur: curTouch?.medianFirstCallDurationMin, comp: compTouch?.medianFirstCallDurationMin },
      { id: 'calls_first_call_duration_median_repeat', bucket: 'repeat',  cur: curTouch?.medianFirstCallDurationMin, comp: compTouch?.medianFirstCallDurationMin },
      { id: 'calls_first_call_duration_median_all',    bucket: 'all',     cur: curTouch?.medianFirstCallDurationMin, comp: compTouch?.medianFirstCallDurationMin },
    ];
    for (const def of medianTotalDefs) {
      if (!withDeps.some(m => m.id === def.id)) continue; // метрика не запрошена в этом вызове
      const current = def.cur ? def.cur[def.bucket] : null;
      const comparison = def.comp ? def.comp[def.bucket] : null;
      totals[def.id] = { current, comparison, ...computeDelta(current, comparison) };
    }
  }

  // «Итого» по объектам (21.09): складывать по строкам нельзя — один адрес
  // бывает и у двух менеджеров, и в двух товарных группах. Настоящее «Итого»
  // движок посчитал отдельной веткой той же выборки (OBJECTS_GRAND_TOTAL_KEY).
  if (objectGrandTotals) {
    const cur = objectMetricValues(objectGrandTotals.cur);
    const comp = objectMetricValues(objectGrandTotals.comp);
    for (const id of OBJECT_METRIC_IDS) {
      if (!withDeps.some(m => m.id === id)) continue;
      const current = cur[id as ObjectMetricId];
      const comparison = comp[id as ObjectMetricId];
      totals[id] = { current, comparison, ...computeDelta(current, comparison) };
    }
  }

  // «Итого» медианы часов до цены (миграция 197) — тот же приём, что у медиан
  // звонков выше: настоящая медиана по всей отфильтрованной совокупности из
  // GRAND_TOTAL-ветки GROUPING SETS, а не сумма/среднее построчных медиан.
  if (priceSpeedGrandTotals) {
    const { cur, comp } = priceSpeedGrandTotals;
    const round1ps = (n: number) => Math.round(n * 10) / 10;
    const psTotalDefs: { id: string; bucket: keyof Bucket }[] = [
      { id: 'price_speed_median_hours', bucket: 'primary' },
      { id: 'price_speed_median_hours_repeat', bucket: 'repeat' },
      { id: 'price_speed_median_hours_all', bucket: 'all' },
    ];
    for (const def of psTotalDefs) {
      if (!withDeps.some(m => m.id === def.id)) continue;
      const current = cur ? round1ps(cur.medianHours[def.bucket]) : null;
      const comparison = comp ? round1ps(comp.medianHours[def.bucket]) : null;
      totals[def.id] = { current, comparison, ...computeDelta(current, comparison) };
    }
  }

  // «Итого» «Ответов на запросы» — общая строка GROUPING SETS: медианы и доли по
  // всей совокупности, сделки без дубля (сумма строк была бы неверной).
  // «Итого» сводки логистов — общая строка buildSummary (медианы по всей совокупности).
  if (logistGrand) {
    for (const id of LOGIST_METRIC_IDS) {
      if (!withDeps.some(m => m.id === id)) continue;
      const current = logistGrand.cur[id] ?? null;
      const comparison = logistGrand.comp[id] ?? null;
      totals[id] = { current, comparison, ...computeDelta(current, comparison) };
    }
  }
  if (responseGrand) {
    for (const id of RESPONSE_METRIC_IDS) {
      if (!withDeps.some(m => m.id === id)) continue;
      const current = responseGrand.cur[id] ?? null;
      const comparison = responseGrand.comp[id] ?? null;
      totals[id] = { current, comparison, ...computeDelta(current, comparison) };
    }
  }

  // «По источникам» считает только запрошенные колонки (#14617): у остальных собираемых метрик «Итого»
  // не ноль, а «не считали» — в ответ их не кладём.
  if (reportSlug === 'by-sources') {
    const counted = new Set(onlyMetricIds);
    for (const m of allMetrics) if ((m.metricType === 'collected' || m.metricType === 'calculated') && !counted.has(m.id)) delete totals[m.id];
  }

  const blocksMs = prof.blocksMs();
  if (prof.totalMs() > SLOW_RUN_LOG_MS) console.log(prof.logLine({
    slug: reportSlug, src: refererSection(req), metrics: `${requested.length}/${withDeps.length}`, rows: mergedRows.length,
  }));
  void logReportRequest(session, req, body, { durationMs: Date.now() - t0, rows: mergedRows.length, blocksMs });
  const resultBody = JSON.stringify({
    rows: mergedRows,
    grouped,
    totals,
    metrics: requested.filter(m => !m.isHiddenInUi),
  });
  // Состав пачки — часть результата (не запуска): кэшируется вместе с телом.
  const resultMeta = batchMeta ? { batch: batchMeta } : undefined;
  box.flight?.resolve({ body: resultBody, meta: resultMeta }, cacheTtlMs);
  return jsonWithMeta(resultBody, {
    ...metaBase,
    ...resultMeta,
    cacheHit: false,
    durationMs: Date.now() - start,
  });
}

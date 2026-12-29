import { isReassign } from '@/features/repeat-kanban/cardManager';
import { NextRequest, NextResponse } from 'next/server';
import { getSession, type SessionUser } from '@/lib/auth/session';
import { hasPerm } from '@/lib/auth/perms';
import { canManageRepeatKanbanSettings, canSeeRepeatKanbanAnalytics } from '@/lib/auth/modulesAccess';
import { ropScope, type RopScope } from '@/features/tv/engine/access';
import { scopeManagers } from '@/features/rop-kanban/engine/kanban';
import { fetchManagerCustomers } from '@/features/customers/engine/customers';
import { notWorkingCheck, zoneAccounts } from '@/features/repeat-kanban/engine/orphans';
import { buildRepeatBoard, type BoardSort, type TaskBucket } from '@/features/repeat-kanban/engine/board';

const TASK_BUCKETS = ['none', 'unread', 'work', 'overdue', 'control', 'done'] as const;
const SORTS = ['default', 'ltv', 'potential', 'fresh', 'task', 'ev', 'tag', 'psum'] as const;
import { resolveManagersForDepartments } from '@/lib/org/teamRoster';
import { analyticsDb } from '@/lib/db/clients';
import { DO_NOT_TOUCH_REASON, brakReasonLabel, COLUMNS, horizonOf, type ColumnKey, type ReviewDecision } from '@/features/repeat-kanban/engine/config';
import { createRepeatTask, deadlineIso, DealCreateError, ropOfManager, closeDealAsLost, read as bxRead } from '@/features/repeat-kanban/engine/createDeal';
import { logEvent, newRequestId, type KanbanEventType } from '@/features/repeat-kanban/engine/log';
import { dealClientKey, decideHideRequest, decideReview, hideFromPool, markBrakNow, postponeCustomer, requestHide, restoreFromBrak, ReviewError, unhide } from '@/features/repeat-kanban/engine/reviews';
import { fetchManagerLoad } from '@/features/repeat-kanban/engine/board';
import { rememberDealClient } from '@/features/repeat-kanban/engine/dealFixes';
import { isFeatureEnabled } from '@/lib/featureFlags';
import { fetchTaskClientKeys } from '@/features/repeat-kanban/engine/taskOwners';
import { fetchRecentReassigns, type Reassign } from '@/features/repeat-kanban/engine/reassigns';
import { memberKeysOf, saveMerge, saveUnmerge } from '@/features/customers/engine/merge';
import { refreshCompanyCustomers } from '@/features/customers/engine/customers';
import { enqueue, fetchQueueItem, issueNow, removeByClient, removeFromQueue, setBoost, type DeadlineRule } from '@/features/repeat-kanban/engine/queue';
import { fetchKanbanSettings, getTemplate, renderTemplate } from '@/features/repeat-kanban/engine/settings';
import { AUTO_TEMPLATE } from '@/features/repeat-kanban/engine/templateChoice';
import { resolvePeriod } from '@/features/repeat-kanban/engine/shippedGroups';
import { setCustomerTags, TagError } from '@/features/repeat-kanban/engine/tags';
import { normalizeParticipants } from '@/features/repeat-kanban/engine/participants';
import { acceptTask, checkTask, closeReplacedTask, closeTasksOnBrak, commentTask, rescheduleTask, returnTask, setTaskAuditors, taskDealState, TaskReviewError } from '@/features/repeat-kanban/engine/taskReview';
import { relatedForViewer, repeatTaskForViewer, TaskWindowError } from '@/features/repeat-kanban/engine/taskWindow';
import { takeAttachmentsNamed } from '@/features/repeat-kanban/engine/attachments';
import { NO_TAG } from '@/features/repeat-kanban/engine/tagColors';

// Канбан повторных продаж (решения владельца 20.10, REPEAT_KANBAN_SPEC.md).
// Гейт — section.repeat_kanban (ролям продаж, миграция 230). Зона — ropScope() сессии,
// как у «Канбана РОПа»: РОП — свои отделы с поддеревом, менеджер — только себя.
// Действия РОПа (задача, сделка, разбор) — только над менеджерами своей зоны и только
// по заказчикам этого менеджера. Задачи — в Битриксе (проект 118), закрывает их постановщик.
import { cleanRule as cleanBrakRule, fetchRules as fetchBrakRules } from '@/features/repeat-kanban/engine/autoBrak';
import type { BrakRuleCore } from '@/features/repeat-kanban/engine/autoBrakTypes';
import { cleanFilters, CustomColumnError, fetchVisibleColumns, type CustomFilters } from '@/features/repeat-kanban/engine/customColumns';
import { systemDb } from '@/lib/db/clients';
import { withBxTrace } from '@/features/repeat-kanban/engine/bxTrace';

/** «И сменить менеджера на…» — любой действующий менеджер компании (11.11, Коваленко: «список даёт только менеджеров
 *  того же отдела, нужны ВСЕ»; раньше — только зона РОПа). Проверка — по оргструктуре. */
async function isActiveManager(id: string): Promise<boolean> {
  const { analyticsDb } = await import('@/lib/db/clients');
  const r = await analyticsDb().query(`SELECT 1 FROM sa.org_resolved_hierarchy WHERE is_active AND manager_bitrix_user_id = $1 LIMIT 1`, [id])
    .catch(e => { console.warn('[repeat-kanban] isActiveManager: база недоступна, проверяю по Битриксу:', e instanceof Error ? e.message : e); return null; });
  // Оргструктура уволенных не снимает (23.12: задачу поставили на уволенную Ефимову) — ещё Увольнятор и живой Битрикс.
  if (r) return r.rows.length > 0 && !(await notWorkingCheck([id]))(id);
  // База не ответила (17.12): раньше это молча становилось «Новый менеджер не найден» — как в БЧ, спрашиваем Битрикс.
  const u = await bxRead<{ ACTIVE?: boolean | string }[]>('user.get', { ID: id }).catch(() => null);
  return u?.[0]?.ACTIVE === true || u?.[0]?.ACTIVE === 'Y';
}

/** «Скрыть у себя» чужие общие колонки — users.ui_prefs.hiddenTodayColumns (миграция 258). */
async function hiddenColumnsOf(userId: string): Promise<number[]> {
  const r = await systemDb().query<{ h: unknown }>(`SELECT ui_prefs->'hiddenTodayColumns' AS h FROM users WHERE id = $1`, [userId]).catch(() => ({ rows: [] as { h: unknown }[] }));
  const h = r.rows[0]?.h;
  return Array.isArray(h) ? h.filter((x): x is number => Number.isInteger(x)) : [];
}
export const dynamic = 'force-dynamic';

const COLUMN_KEYS = new Set<string>(COLUMNS.map(c => c.key));

/** Менеджеры выбранных отделов (вместе с потомками) — резолвер тот же, что у «Моей
 *  команды» (lib/org/teamRoster). */
async function managersOfDepartments(deptIds: string[]): Promise<{ id: string; name: string }[]> {
  // DepartmentPicker кладёт в адрес ЧИСЛОВЫЕ id отделов Битрикса (bitrix_department_id,
  // `?dept=24,625,34`), а резолвер ждёт UUID sa.departments. Живой баг 20.10: Москва →
  // пусто, потому что проверял руками UUID из дерева, а не то, что шлёт пикер. Берём оба.
  const numeric = deptIds.filter(x => /^\d+$/.test(x));
  const uuids = deptIds.filter(x => !/^\d+$/.test(x));
  if (numeric.length) {
    const r = await analyticsDb().query<{ id: string }>(
      `SELECT id::text AS id FROM sa.departments WHERE bitrix_department_id::text = ANY($1::text[])`, [numeric],
    );
    uuids.push(...r.rows.map(x => x.id));
  }
  const rows = await resolveManagersForDepartments(uuids);
  const seen = new Map<string, string>();
  for (const m of rows) if (/^\d+$/.test(String(m.managerId))) seen.set(String(m.managerId), m.name || m.login || String(m.managerId));
  return [...seen].map(([id, name]) => ({ id, name })).sort((x, y) => x.name.localeCompare(y.name, 'ru'));
}

async function context(session: SessionUser) {
  const scope: RopScope = await ropScope(session);
  const managers = await scopeManagers(scope);
  // РОП = в зоне есть кто-то кроме него самого.
  const canManage = !scope.selfOnly && managers.some(m => m.id !== session.bitrixUserId);
  return { scope, managers, canManage };
}

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasPerm(session, 'section.repeat_kanban')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  const sp = new URL(req.url).searchParams;
  // ?managers=id,id — отмеченные галочками (старый ?manager=id — тоже принимаем: ссылки).
  const rawMgrs = [...(sp.get('managers') ?? '').split(','), sp.get('manager') ?? ''].filter(x => /^\d{1,10}$/.test(x));
  const type = sp.get('type');
  const limits: Partial<Record<ColumnKey, number>> = {};
  for (const [k, v] of sp) {
    if (k.startsWith('n_') && COLUMN_KEYS.has(k.slice(2)) && /^\d{1,4}$/.test(v)) limits[k.slice(2) as ColumnKey] = Number(v);
  }
  try {
    const ctx = await context(session);
    const deptIds = (sp.get('dept') ?? '').split(',').filter(x => /^[0-9a-f-]{1,40}$/i.test(x)).slice(0, 300);
    // Отделы сужают зону, но не расширяют: чужой отдел в параметре даст пустой список.
    // Полный доступ (админ): менеджеры отделов берутся напрямую из оргструктуры. Раньше
    // они пересекались со списком дерева «Телевизоров» (scopeManagers), где нет, например,
    // стажировки и части филиалов — у админа выбор отделов давал пустую доску (20.10).
    // РОПу — пересечение с его зоной: отдел вне зоны даст пусто.
    const inDepts = deptIds.length ? await managersOfDepartments(deptIds) : null;
    const zone = new Set(ctx.managers.map(m => m.id));
    // Зона РОПа — и менеджеры его отделов по оргструктуре (список «Телевизоров» неполон).
    if (inDepts && !ctx.scope.full && ctx.scope.allowedDeptIds?.size) {
      for (const m of await managersOfDepartments([...ctx.scope.allowedDeptIds])) zone.add(m.id);
    }
    let managers: { id: string; name: string }[] = !inDepts ? ctx.managers : ctx.scope.full ? inDepts : inDepts.filter(m => zone.has(m.id));
    const canManage = ctx.canManage;
    // «Ничьи задачи» (отзыв РОПа 14.12): РОПу пикер помечает неработающие аккаунты (off) и добавляет ответственных
    // открытых задач повторки из зоны, которых в списке нет; пустое имя — из Битрикса. ?orphans=1 — доска по ним.
    // С фильтром отделов не добавляем (отдел ушедшего — по оргструктуре, а она отстаёт): только пометки.
    const wantAccounts = canManage && (sp.get('meta') === '1' || sp.get('orphans') === '1');
    const accounts = wantAccounts ? await zoneAccounts(ctx.scope, managers).catch(e => {
      console.warn('[repeat-kanban] аккаунты зоны:', e instanceof Error ? e.message : e); return null;
    }) : null;
    if (accounts) {
      const listed = new Set(managers.map(m => m.id));
      managers = accounts.filter(a => listed.has(a.id) || !inDepts).map(a => ({ id: a.id, name: a.name }));
    }
    // ?meta=1 — только список менеджеров (для пикера: виден сразу, не ждёт сборки доски).
    // Загрузка менеджеров (норма задач) — рядом с именами в пикере.
    if (sp.get('meta') === '1') {
      const load = await fetchManagerLoad(managers.map(m => m.id));
      const offOf = new Map((accounts ?? []).map(a => [a.id, a.off]));
      return NextResponse.json({ managers: managers.map(m => ({ ...m, load: load[m.id] ?? 0, ...(offOf.get(m.id) ? { off: offOf.get(m.id) } : {}) })) }, { headers: { 'Cache-Control': 'no-store' } });
    }
    let preview: { filters: CustomFilters } | null = null;
    if (sp.get('colPreview')) {
      try { preview = { filters: cleanFilters(JSON.parse(sp.get('colPreview')!)) }; }
      catch (e) { return NextResponse.json({ preview: { total: 0, ltv: 0 }, error: e instanceof CustomColumnError ? e.message : 'Некорректные условия' }); }
    }
    // Предпросмотр окна автобрака (265): {column, mode, filters} — только РОПу.
    let abPreview: BrakRuleCore | null = null;
    if (sp.get('abPreview') && canManage) {
      try { const v = cleanBrakRule({ ...JSON.parse(sp.get('abPreview')!), reason: 'nothing_needed' }); abPreview = { column: v.column, mode: v.mode, filters: v.filters }; }
      catch (e) { return NextResponse.json({ brak: null, error: e instanceof Error ? e.message : 'Некорректные условия' }); }
    }
    const inList = new Set(managers.map(m => m.id));
    const selected = rawMgrs.filter(id => inList.has(id));
    if (inDepts && managers.length === 0) {
      const board = await buildRepeatBoard({ managers: [], selectedManagers: [], typeFilter: null, canManage });
      return NextResponse.json({ ...board, notice: 'В выбранных отделах нет менеджеров из вашей зоны.' }, { headers: { 'Cache-Control': 'no-store' } });
    }
    const board = await buildRepeatBoard({
      managers, selectedManagers: selected, typeFilter: type && /^[a-z_]{2,30}$/.test(type) ? type : null, limits, canManage,
      // ?pg=Газобетон|Кровля — группы через «|» (в названиях групп бывают запятые).
      poolGroups: (sp.get('pg') ?? '').split('|').map(x => x.trim()).filter(x => x.length > 0 && x.length < 120).slice(0, 50),
      // ?pgm=ever&pgp=1y (или pgp=custom&pgf=…&pgt=…) — «отгружали когда-либо за период», на всю доску.
      groupsEver: sp.get('pgm') === 'ever' ? resolvePeriod(sp.get('pgp'), sp.get('pgf'), sp.get('pgt')) : null,
      taskFilter: (sp.get('tasks') ?? '').split(',').filter((x): x is TaskBucket => (TASK_BUCKETS as readonly string[]).includes(x)),
      // ?mine=1 — «Мои задачи»: я постановщик, соисполнитель или наблюдатель (10.11).
      mineOf: sp.get('mine') === '1' ? session.bitrixUserId : null,
      outcome: sp.get('outcome') === 'won' || sp.get('outcome') === 'lost' ? sp.get('outcome') as 'won' | 'lost' : null,
      // ?ships=1,4-5 — количество отгрузок заказчика (корзины SHIP_BUCKETS).
      shipCounts: (sp.get('ships') ?? '').split(',').filter(x => /^(0|1|2|3|4-5|6-9|10\+)$/.test(x)),
      // Сумма отгрузок за период (29.10): ?ssf=&sst= (YYYY-MM-DD, по умолчанию — последние 12 мес.), ?smin=&smax= ₽.
      // Включается фильтром суммы или сортировкой psum.
      shipSum: (() => {
        const num = (v: string | null) => (v && /^\d{1,12}$/.test(v) ? Number(v) : null);
        const min = num(sp.get('smin')), max = num(sp.get('smax'));
        if (min === null && max === null && sp.get('sort') !== 'psum') return null;
        const ymd = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
        const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
        const from = ymd(sp.get('ssf')) ?? new Date(Date.parse(`${today}T00:00:00Z`) - 365 * 86_400_000).toISOString().slice(0, 10);
        const toIncl = ymd(sp.get('sst')) ?? today;
        return { from, to: new Date(Date.parse(`${toIncl}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10), min, max };
      })(),
      search: (sp.get('q') ?? '').trim().slice(0, 80) || null,
      // ?tags=12,15,none — теги (любой из), none — без тегов (миграция 245).
      viewerUserId: session.id,
      // Значок разбора звонков — тем, кто может разбирать (право ИИ-анализа; владелец: «видят только РОПы»).
      withAi: hasPerm(session, 'action.ai_call_analysis'),
      aiFilter: (['yes', 'new', 'no', 'candidate', 'requested'] as const).find(x => x === sp.get('ai')) ?? null,
      // ?shf=&sht= — дата последней отгрузки (YYYY-MM-DD, МСК, включительно).
      shipFrom: /^\d{4}-\d{2}-\d{2}$/.test(sp.get('shf') ?? '') ? sp.get('shf') : null,
      shipTo: /^\d{4}-\d{2}-\d{2}$/.test(sp.get('sht') ?? '') ? sp.get('sht') : null,
      // ?offer=Окна и двери|Кровля — «что можно предложить» (группы через «|»).
      offerGroups: (sp.get('offer') ?? '').split('|').map(x => x.trim()).filter(x => x.length > 0 && x.length < 120).slice(0, 30),
      tags: (sp.get('tags') ?? '').split(',').filter(x => /^\d{1,9}$/.test(x) || x === NO_TAG).slice(0, 50),
      sort: (SORTS as readonly string[]).includes(sp.get('sort') ?? '') ? sp.get('sort') as BoardSort : 'default',
      // Свои колонки «Сегодня» (10.11) — только РОПу; ?colPreview={фильтры} — предпросмотр формы (ответ — только preview).
      customColumns: canManage && !preview ? await fetchVisibleColumns(session.id, await hiddenColumnsOf(session.id)) : [],
      previewColumn: preview,
      // Автобрак (265): правила смотрящего (с авто — кандидаты скрыты, ?showab=1 — показать); ?abPreview= — окно правила.
      // .catch: до миграции 265 таблицы нет — доска не должна падать из-за автобрака.
      brakRules: canManage && !preview && !abPreview ? (await fetchBrakRules(session.id).catch(() => [])).map(r => ({ column: r.column, mode: r.mode, filters: r.filters, auto: r.auto })) : [],
      showAutoBrak: sp.get('showab') === '1',
      brakPreview: abPreview,
      // Период доски (собрание 10.12): ?hz=1y|2y|3y|all, по умолчанию — год. Окно автобрака — по всем заказчикам колонки,
      // как ночной прогон и «Применить» (иначе предпросмотр разошёлся бы с тем, что уйдёт в брак).
      horizonMonths: abPreview ? null : horizonOf(sp.get('hz')).months,
      // Карточки по исполнителю задачи (22.12). Автобрак считает заказчиков менеджера — в его предпросмотр не добавляем.
      withTaskOwners: !abPreview,
      orphansOnly: canManage && sp.get('orphans') === '1',
    });
    if (preview) return NextResponse.json({ preview: board.preview ?? { total: 0, ltv: 0 } }, { headers: { 'Cache-Control': 'no-store' } });
    if (abPreview) return NextResponse.json({ brak: board.brak?.[`preview:${abPreview.column}`] ?? null }, { headers: { 'Cache-Control': 'no-store' } });
    return NextResponse.json({ ...board, mergeEnabled: await isFeatureEnabled('customer_merge'), viewerBitrixId: session.bitrixUserId, canSeeAnalytics: canSeeRepeatKanbanAnalytics(session) || session.roleName === 'РОП' || canManage, canManageSettings: canManageRepeatKanbanSettings(session) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('[repeat-kanban]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Не удалось собрать канбан' }, { status: 500 });
  }
}

const KEY_RE = /^[ckx]\d{1,12}$/;

/** Заказчик действительно в списке этого менеджера (кэш «Моих заказчиков»). */
async function ownsClient(managerId: string, clientKey: string): Promise<boolean> {
  // Только что сменили менеджера из Монолитики, снимок ещё не пересчитан (reassigns.ts, 27.10):
  // новый — уже хозяин, прежний — уже нет.
  const mv = (await fetchRecentReassigns().catch(() => new Map<string, Reassign>())).get(clientKey);
  if (mv) return mv.to === managerId;
  const rows = await fetchManagerCustomers(Number(managerId));
  return rows.some(r => r.clientKey === clientKey);
}

/** Заказчик чужого менеджера, но с открытой задачей повторки у человека из зоны РОПа — на доске такая карточка есть
 *  (taskOwners.ts, 22.12), значит и действия с ней доступны: принять задачу, вернуть, разобрать отказ. */
async function clientByTaskInZone(managerId: string, clientKey: string, zoneIds: string[]): Promise<boolean> {
  if (!/^\d{1,10}$/.test(managerId)) return false;
  const row = (await fetchManagerCustomers(Number(managerId))).find(r => r.clientKey === clientKey);
  if (!row) return false;
  const keys = await fetchTaskClientKeys(zoneIds);
  return (row.memberKeys ?? [row.clientKey]).some(k => keys.has(k));
}

/** Журнал действий (08.12 — отказы, 17.12 — все): «Сменить менеджера» у просроченной задачи не оставила в app.log ни строки,
 *  что ушло в Битрикс. Теперь каждое действие — строка, как у «[big-deals action]»: кто (id Битрикса), действие,
 *  задача/сделка/менеджеры, вызовы Битрикса (bxTrace: «метод!» — отказ, «@user» — от имени сотрудника), статус и текст
 *  ошибки. Без ПДн: ни комментариев, ни имён заказчиков, ни параметров вызовов. */
export async function POST(req: NextRequest) {
  const probe = await req.clone().json().catch(() => null) as Record<string, unknown> | null;
  const t0 = Date.now();
  const { run, calls } = withBxTrace(() => handlePost(req));
  const res = await run;
  if (res.status === 401) return res;
  const num = (v: unknown) => (typeof v === 'number' || typeof v === 'string') && /^\d{1,12}$/.test(String(v)) ? String(v) : '-';
  const by = await getSession().then(s => s?.bitrixUserId ?? s?.id ?? '-', () => '-');
  const head = `[repeat-kanban action] by=${by} ${typeof probe?.action === 'string' ? probe.action.slice(0, 40) : '-'}`
    + ` task=${num(probe?.taskId)} deal=${num(probe?.dealId)} manager=${num(probe?.managerId)} newManager=${num(probe?.newManagerId)}`
    + ` rollback=${probe?.rollback === true} calls=${calls.join(',') || '-'} ${Date.now() - t0}ms`;
  if (res.status >= 400) {
    const err = await res.clone().json().then((j: { error?: unknown }) => String(j.error ?? ''), () => '');
    console.warn(`${head} ОТКАЗ ${res.status} — ${err.slice(0, 300)}`);
  } else {
    const j = await res.clone().json().catch(() => null) as Record<string, unknown> | null;
    const extra = j ? ['taskId', 'dealId', 'dealMode', 'oldClosed', 'reassignWorkflowId'].filter(k => j[k] !== undefined && j[k] !== null).map(k => `${k}=${String(j[k]).slice(0, 20)}`).join(' ') : '';
    console.info(`${head} OK${extra ? ` ${extra}` : ''}`);
  }
  return res;
}

async function handlePost(req: NextRequest): Promise<NextResponse> {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasPerm(session, 'section.repeat_kanban')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body.action !== 'string') return NextResponse.json({ error: 'Некорректный запрос' }, { status: 400 });

  // Журнал (миграция 231): одна кнопка = один request_id; колонку карточки присылает клиент.
  const rid = newRequestId();
  const columnBefore = typeof body.column === 'string' ? body.column.slice(0, 40) : null;
  try {
    // ── Действия РОПа ──────────────────────────────────────────────────────
    const { scope, managers, canManage } = await context(session);
    // «Предложить скрыть» — менеджер по СВОЕМУ заказчику (владелец 21.10: скрывает только РОП,
    // менеджер предлагает — аудит Fable: «менеджер может прятать неудобных»).
    if (body.action === 'request_hide') {
      const ck = String(body.clientKey ?? '');
      const mid = String(body.managerId ?? '');
      const allowed = KEY_RE.test(ck) && (mid === session.bitrixUserId || (canManage && managers.some(m => m.id === mid)));
      if (!allowed || !(await ownsClient(mid, ck))) return NextResponse.json({ error: 'Заказчик не в вашей зоне' }, { status: 403 });
      await requestHide({ clientKey: ck, managerId: mid, until: String(body.until ?? ''), comment: String(body.comment ?? ''), session });
      await logEvent(session, { type: 'hide_requested', requestId: rid, clientKey: ck, managerId: mid, columnBefore, payload: { until: body.until, comment: body.comment } });
      return NextResponse.json({ ok: true });
    }
    // Теги заказчика (миграция 245, владелец 22.10): РОП — по заказчикам своей зоны, менеджер — по своим.
    // Ставятся/снимаются только видимые смотрящему теги: базовые и его личные.
    if (body.action === 'set_tags') {
      const ck = String(body.clientKey ?? '');
      const mid = String(body.managerId ?? '');
      const allowed = KEY_RE.test(ck) && (mid === session.bitrixUserId || managers.some(m => m.id === mid));
      if (!allowed || !(await ownsClient(mid, ck))) return NextResponse.json({ error: 'Заказчик не в вашей зоне' }, { status: 403 });
      const tags = await setCustomerTags(session, ck, body.tagIds);
      await logEvent(session, { type: 'tags_set', requestId: rid, clientKey: ck, managerId: mid, columnBefore, payload: { tags } });
      return NextResponse.json({ ok: true, tags });
    }
    // «Скрыть из пула» / «Вернуть в пул» — только РОП (с 21.10; раньше — и менеджер по своим).
    if (body.action === 'hide' || body.action === 'unhide') {
      const ck = String(body.clientKey ?? '');
      const mid = String(body.managerId ?? '');
      const allowed = KEY_RE.test(ck) && canManage && managers.some(m => m.id === mid);
      if (!allowed || !(await ownsClient(mid, ck))) return NextResponse.json({ error: canManage ? 'Заказчик не в вашей зоне' : 'Скрывает РОП — предложите скрыть' }, { status: 403 });
      if (body.action === 'hide') {
        await hideFromPool({ clientKey: ck, until: String(body.until ?? ''), comment: String(body.comment ?? ''), session });
        await logEvent(session, { type: 'hidden', requestId: rid, clientKey: ck, managerId: mid, columnBefore, payload: { until: body.until, comment: body.comment } });
      } else {
        await unhide(ck, session);
        await logEvent(session, { type: 'unhidden', requestId: rid, clientKey: ck, managerId: mid, columnBefore });
      }
      return NextResponse.json({ ok: true });
    }
    if (!canManage) return NextResponse.json({ error: 'Действие доступно РОПу' }, { status: 403 });

    // ── Склейка заказчиков «один человек — один заказчик» (миграция 243, владелец 22.10: «объединять
    // может только РОП и старше»). Обе карточки — в зоне РОПа; применится при пересчёте снимка (~20 с).
    if (body.action === 'merge' || body.action === 'unmerge') {
      if (!(await isFeatureEnabled('customer_merge'))) return NextResponse.json({ error: 'Склейка заказчиков ещё не включена' }, { status: 400 });
      const zone = new Set(managers.map(m => m.id));
      const by = { login: session.login, name: session.displayName ?? null, bitrixId: session.bitrixUserId ?? null };
      const ck = String(body.clientKey ?? ''), mid = String(body.managerId ?? '');
      if (!KEY_RE.test(ck) || !zone.has(mid) || !(await ownsClient(mid, ck))) return NextResponse.json({ error: 'Заказчик не в вашей зоне' }, { status: 403 });
      if (body.action === 'merge') {
        const other = String(body.otherKey ?? ''), otherMid = String(body.otherManagerId ?? '');
        if (!KEY_RE.test(other) || other === ck || !zone.has(otherMid) || !(await ownsClient(otherMid, other))) return NextResponse.json({ error: 'Вторая карточка не в вашей зоне' }, { status: 403 });
        const primary = body.primary === 'other' ? other : ck;
        const member = primary === ck ? other : ck;
        const comment = typeof body.comment === 'string' && body.comment.trim() ? body.comment.trim().slice(0, 500) : null;
        await saveMerge({ memberKey: member, primaryKey: primary, comment, by });
        await logEvent(session, { type: 'customers_merged', requestId: rid, clientKey: primary, managerId: mid, columnBefore,
          payload: { member, primary, comment, managersBefore: [mid, otherMid] } });
      } else {
        const member = String(body.memberKey ?? '');
        if (!KEY_RE.test(member) || !(await memberKeysOf(ck)).includes(member)) return NextResponse.json({ error: 'Эта карточка не входит в заказчика' }, { status: 400 });
        const how = await saveUnmerge({ memberKey: member, by });
        await logEvent(session, { type: how === 'split' ? 'customers_split' : 'customers_unmerged', requestId: rid, clientKey: ck, managerId: mid, columnBefore, payload: { member } });
      }
      // Пересчёт снимка (~20 с) — в фоне; доска обновится сама (опрос раз в минуту).
      void refreshCompanyCustomers().catch(e => console.warn('[repeat-kanban merge] пересчёт снимка:', e instanceof Error ? e.message : e));
      return NextResponse.json({ ok: true });
    }

    // ── Очередь задач (миграция 237, владелец 22.10) ──────────────────────────
    if (body.action.startsWith('queue_')) {
      const zone = new Set(managers.map(m => m.id));
      if (body.action === 'queue_add') {
        if (!session.bitrixUserId) return NextResponse.json({ error: 'Нет привязки к Битриксу — некому быть постановщиком' }, { status: 400 });
        const raw = (Array.isArray(body.items) ? body.items : []).slice(0, 3000) as { clientKey?: unknown; managerId?: unknown }[];
        // Проверка «заказчик у этого менеджера» — по менеджеру один раз (список из снимка).
        const own = new Map<string, Set<string>>();
        const items: { clientKey: string; managerId: string }[] = [];
        let skipped = 0;
        for (const it of raw) {
          const ck = String(it.clientKey ?? ''), mid = String(it.managerId ?? '');
          if (!KEY_RE.test(ck) || !zone.has(mid)) { skipped++; continue; }
          if (!own.has(mid)) own.set(mid, new Set((await fetchManagerCustomers(Number(mid))).map(r => r.clientKey)));
          if (!own.get(mid)!.has(ck)) { skipped++; continue; }
          items.push({ clientKey: ck, managerId: mid });
        }
        let newResponsibleId: string | null = null;
        if (typeof body.newManagerId === 'string' && /^\d{1,10}$/.test(body.newManagerId)) {
          if (!(await fetchKanbanSettings()).reassignEnabled) return NextResponse.json({ error: 'Смена менеджера выключена в настройках канбана' }, { status: 400 });
          if (!(await isActiveManager(body.newManagerId))) return NextResponse.json({ error: 'Новый менеджер не найден среди действующих менеджеров' }, { status: 400 });
          newResponsibleId = body.newManagerId;
        }
        const rule = (['window', 'today', '3', '7'] as const).includes(body.deadlineRule as DeadlineRule) ? body.deadlineRule as DeadlineRule : 'window';
        const time = typeof body.deadlineTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(body.deadlineTime) ? body.deadlineTime : '19:00';
        // «Выдать не раньше» (миграция 263): только будущая дата, не дальше года.
        const todayMsk = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
        const yearMsk = new Date(Date.now() + 3 * 3600_000 + 366 * 86_400_000).toISOString().slice(0, 10);
        const notBefore = typeof body.notBefore === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.notBefore) && body.notBefore > todayMsk && body.notBefore <= yearMsk ? body.notBefore : null;
        const r = await enqueue({
          items, queuedBy: session.bitrixUserId, queuedByName: session.displayName,
          templateId: typeof body.templateId === 'number' ? body.templateId : null,
          comment: typeof body.comment === 'string' && body.comment.trim() ? body.comment.trim().slice(0, 3000) : null,
          deadlineRule: rule, deadlineTime: time, newResponsibleId,
          participants: normalizeParticipants(body.participants),
          notBefore,
        });
        return NextResponse.json({ ...r, skipped });
      }
      const qid = Number(body.id);
      const item = Number.isInteger(qid) && qid > 0 ? await fetchQueueItem(qid) : null;
      if (!item || !zone.has(item.managerId)) return NextResponse.json({ error: 'Позиция не найдена в вашей зоне' }, { status: 404 });
      if (body.action === 'queue_remove') { await removeFromQueue(qid, 'manual', session.bitrixUserId); return NextResponse.json({ ok: true }); }
      if (body.action === 'queue_boost') { await setBoost(qid, Number(body.boost) || 0); return NextResponse.json({ ok: true }); }
      if (body.action === 'queue_issue_now') return NextResponse.json(await issueNow(qid, session.bitrixUserId));
      return NextResponse.json({ error: 'Неизвестное действие очереди' }, { status: 400 });
    }

    const clientKey = String(body.clientKey ?? '');
    const managerId = String(body.managerId ?? '');
    if (!KEY_RE.test(clientKey) || !(managers.some(m => m.id === managerId) || await clientByTaskInZone(managerId, clientKey, managers.map(m => m.id)))) {
      return NextResponse.json({ error: 'Менеджер вне вашей зоны' }, { status: 403 });
    }
    if (!(await ownsClient(managerId, clientKey))) return NextResponse.json({ error: 'Заказчик не в списке менеджера' }, { status: 403 });

    // Постановка задачи (кнопка и «Вернуть менеджеру» на разборе) — один путь (createDeal.ts).
    // Вложения (attachments.ts): токены загруженных перед действием файлов → id Диска с именами (подпись в чате задачи).
    const files = takeAttachmentsNamed(session.login, body.attachments).map(f => ({ id: f.diskId, name: f.name }));
    const authorName = session.displayName || session.login;
    const runTask = async (comment: string, logType?: KanbanEventType) => {
      // Постановщик — тот, кто нажал (владелец 21.10, Коваленко: «от того, кто ставит»; раньше у
      // полного доступа подставлялся РОП менеджера по структуре — все задачи шли от Осипова).
      const creator = session.bitrixUserId ?? (await ropOfManager(managerId));
      if (!creator) throw new DealCreateError('Не удалось определить постановщика: нет привязки к Битриксу');
      const deadlineDate = typeof body.deadline === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.deadline) ? body.deadline : null;
      const deadlineTime = typeof body.deadlineTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(body.deadlineTime) ? body.deadlineTime : '19:00';
      // Срок в прошлом допустим — задача сразу просрочена (владелец 14.12: «Да пусть ставят на любое время. Хоть в прошлое»; до 14.12 — отказ).
      // «И сменить менеджера на …» — РОП, включено в настройках, новый менеджер — из зоны.
      let newResponsibleId: string | null = null;
      if (typeof body.newManagerId === 'string' && /^\d{1,10}$/.test(body.newManagerId)) {
        // Совпал с ответственным сделки — смены не будет (createDeal.ts сверяет с Битриксом). С managerId не сравниваем:
        // это продавец, а сделку мог вести уже другой — тогда выбор продавца молча пропадал (24.12).
        if (!(await fetchKanbanSettings()).reassignEnabled) throw new DealCreateError('Смена менеджера выключена в настройках канбана');
        if (!(await isActiveManager(body.newManagerId))) throw new DealCreateError('Новый менеджер не найден среди действующих менеджеров');
        newResponsibleId = body.newManagerId;
      }
      const res = await createRepeatTask({ clientKey, fallbackManagerId: managerId, creatorBitrixId: creator, comment, commentAuthorId: session.bitrixUserId, deadlineDate, deadlineTime, newResponsibleId,
        participants: normalizeParticipants(body.participants), attachments: files, commentAuthorName: authorName });
      // Поставили «Сразу» — позиция этого заказчика в очереди больше не нужна.
      await removeByClient(clientKey, 'manual', session.bitrixUserId).catch(() => {});
      // Синк может не донести клиента новой сделки (21.10: так карточки оставались в пуле).
      rememberDealClient(res.dealId, clientKey);
      const type = logType ?? (res.dealMode === 'created' ? 'deal_task_created' : res.dealMode === 'reopened' ? 'deal_returned_from_reject' : 'task_created');
      await logEvent(session, { type, requestId: rid, clientKey, managerId, columnBefore, dealId: res.dealId, taskId: res.taskId,
        payload: { comment, creator, responsible: res.responsibleId, deadline: deadlineDate, deadlineTime, templateId: typeof body.templateId === 'number' ? body.templateId : null,
          dealMode: res.dealMode, reassignedTo: newResponsibleId, reassignWorkflowId: res.reassignWorkflowId ?? null, accomplices: res.accomplices ?? [], auditors: res.auditors ?? [] } });
      if (res.chatPosted) await logEvent(session, { type: 'task_comment_posted', requestId: rid, clientKey, managerId, columnBefore, dealId: res.dealId, taskId: res.taskId });
      if (newResponsibleId && (res.reassignWorkflowId || newResponsibleId !== managerId)) await logEvent(session, { type: 'manager_reassigned', requestId: rid, clientKey, managerId, columnBefore, dealId: res.dealId, taskId: res.taskId,
        payload: { from: managerId, to: newResponsibleId, workflowId: res.reassignWorkflowId ?? null } });
      return res;
    };

    // Окно задачи (ТЗ 03.12): сообщение в чат без смены статуса и наблюдатели открытой задачи.
    if (body.action === 'task_comment' || body.action === 'task_auditors') {
      const taskId = Number(body.taskId);
      const a = await repeatTaskForViewer(session, taskId);
      if (body.action === 'task_comment' && body.relatedTaskId !== undefined) {
        // Сообщение в другую задачу клиента (вкладки задач над чатом, как у больших) — тот же postToTaskChat
        // от имени нажавшего; связанная должна быть привязана к контакту/компании/сделке этого клиента (relatedForViewer).
        const relId = Number(body.relatedTaskId);
        await relatedForViewer(session, taskId, relId);
        const text = typeof body.text === 'string' ? body.text : '';
        const res = await commentTask({ taskId: relId, authorId: session.bitrixUserId, authorName, text, files, current: { responsibleId: null, createdById: null, auditors: [], accomplices: [] }, canManage: false });
        await logEvent(session, { type: 'task_chat_message', requestId: rid, clientKey, managerId, columnBefore, dealId: a.dealId || null, taskId, payload: { chars: text.length, files: files.length, relatedTaskId: relId } });
        return NextResponse.json({ ok: true, ...res });
      }
      if (body.action === 'task_comment') {
        const text = typeof body.text === 'string' ? body.text : '';
        const addAuditors = Array.isArray(body.addAuditors) ? body.addAuditors.map(String) : [];
        const res = await commentTask({ taskId, authorId: session.bitrixUserId, authorName, text, files, addAuditors, current: a, canManage: a.canManage });
        await logEvent(session, { type: 'task_chat_message', requestId: rid, clientKey, managerId, columnBefore, dealId: a.dealId || null, taskId, payload: { chars: text.length, files: files.length, addAuditors } });
        return NextResponse.json({ ok: true, ...res });
      }
      if (!a.canManage) return NextResponse.json({ error: 'Наблюдателей меняет РОП задачи' }, { status: 403 });
      const auditors = Array.isArray(body.auditors) ? body.auditors.map(String) : [];
      await setTaskAuditors({ taskId, authorId: session.bitrixUserId, auditors });
      await logEvent(session, { type: 'task_auditors_set', requestId: rid, clientKey, managerId, columnBefore, dealId: a.dealId || null, taskId, payload: { before: a.auditors, after: auditors } });
      return NextResponse.json({ ok: true });
    }

    // «Перенести срок» открытой задачи (16.11, taskReview.rescheduleTask).
    if (body.action === 'task_reschedule') {
      const taskId = Number(body.taskId), dealId = Number(body.dealId);
      if (!Number.isInteger(taskId) || taskId <= 0 || !Number.isInteger(dealId) || dealId <= 0) return NextResponse.json({ error: 'Нет задачи или сделки' }, { status: 400 });
      const d = typeof body.deadline === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.deadline) ? body.deadline : null;
      const t = typeof body.deadlineTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(body.deadlineTime) ? body.deadlineTime : '19:00';
      if (!d) return NextResponse.json({ error: 'Укажите новую дату' }, { status: 400 });
      const comment = typeof body.comment === 'string' ? body.comment.slice(0, 2000) : '';
      const res = await rescheduleTask({ taskId, dealId, deadline: `${d}T${t}:00+03:00`, comment, authorId: session.bitrixUserId });
      await logEvent(session, { type: 'task_rescheduled', requestId: rid, clientKey, managerId, columnBefore, dealId, taskId, payload: { deadline: `${d} ${t}`, comment, commented: res.commented } });
      return NextResponse.json({ ok: true, ...res });
    }

    // Приёмка задачи из канбана (владелец 22.10): принять / принять и закрыть сделку в брак / на доработку.
    if (body.action === 'task_accept' || body.action === 'task_return') {
      const taskId = Number(body.taskId), dealId = Number(body.dealId);
      if (!Number.isInteger(taskId) || taskId <= 0 || !Number.isInteger(dealId) || dealId <= 0) return NextResponse.json({ error: 'Нет задачи или сделки' }, { status: 400 });
      const comment = typeof body.comment === 'string' ? body.comment.trim().slice(0, 3000) : '';
      if (body.action === 'task_return') {
        const d = typeof body.deadline === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.deadline) ? body.deadline : null;
        const t = typeof body.deadlineTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(body.deadlineTime) ? body.deadlineTime : '19:00';
        // Сделка задачи закрыта (отказ / отгружена) — вернуть задачу нельзя, только «Откатить и создать задачу»
        // (владелец 23.10). Кнопку выбирает клиент по доске, стадию сверяем по Битриксу: доска могла отстать.
        const state = await taskDealState(dealId);
        const wantRollback = body.rollback === true;
        // «Сменить менеджера» (08.12, сделка 204874): новая задача новому менеджеру ставится при любой стадии сделки
        // (runTask сам откроет отказную или заведёт новую после отгрузки), поэтому расхождение доски с Битриксом
        // (доска думает «в работе», а сделку уже закрыли в отказ, или наоборот) смену не блокирует — раньше тут был 409.
        // Сверяем с живым исполнителем задачи, а не с managerId карточки (продавец): иначе выбор того же исполнителя
        // закрывал задачу и ставил новую, а выбор продавца пропадал (24.12).
        const wantReassign = isReassign(body.newManagerId, null)
          && isReassign(body.newManagerId, String((await checkTask(taskId, dealId, { allowDone: true, anyStatus: true })).responsibleId ?? '') || null);
        // Доска думает «в отказе», а сделка в Битриксе уже снова в работе (29.12, сделка 171285: копия сделок отстала на часы, и
        // «На доработку» отвечала «обновите доску», хотя обновлять было нечего) — откатывать нечего, задача просто
        // возвращается менеджеру обычным путём ниже.
        const alreadyOpen = !wantReassign && wantRollback && state === 'open';
        if (!wantReassign && !wantRollback && state !== 'open') {
          return NextResponse.json({ error: `Сделка #${dealId} уже ${state === 'lost' ? 'закрыта в отказ' : 'отгружена'} — обновите доску` }, { status: 409 });
        }
        // «На доработку» со сменой менеджера (12.11, Коваленко: «одну хотел перевести на другого менеджера» — сделка
        // открыта, а смены не было): задачу не возвращаем, а ставим новую уже новому менеджеру (БП «Сменить
        // ответственного» в runTask), старую закрываем — тот же путь, что «Откатить и создать задачу».
        const reassignOpen = wantReassign;
        // «На доработку» по задаче, удалённой в Битриксе (13.11): вернуть её нельзя — ставим новую, как при замене.
        const taskGone = state === 'open' && !reassignOpen && (await checkTask(taskId, dealId, { allowDone: true })).deleted === true;
        if (state !== 'open' || reassignOpen || taskGone) {
          // Комментарий при откате / смене менеджера необязателен (собрание 07.12): пусто — новой задаче общий текст.
          // По удалённой задаче описывать нечего — там текст обязателен.
          if (taskGone && comment.length < 3) return NextResponse.json({ error: 'Напишите, что сделать' }, { status: 400 });
          // Старую задачу уже могли закрыть в Битриксе руками (09.11, копия задач отстаёт) — новую ставим всё равно.
          // Статус старой не важен (17.12): смену менеджера делают и из просроченной / «в работе» — она закроется ниже.
          const old = await checkTask(taskId, dealId, { allowDone: true, anyStatus: true });
          const why = reassignOpen ? 'передано другому менеджеру' : taskGone ? 'старую задачу удалили в Битриксе' : state === 'lost' ? `сделка #${dealId} была закрыта в отказ` : `сделка #${dealId} уже отгружена`;
          const res = await runTask(`Повторно вместо задачи #${taskId} (${why}):\n${comment || 'Позвони, уточни потребность.'}`);
          const closed = String(old.status) === '5' ? true
            : await closeReplacedTask({ taskId, authorId: session.bitrixUserId, newTaskId: res.taskId, newDealId: res.dealId, reopened: res.dealMode !== 'created', reason: reassignOpen ? 'заказчик передан другому менеджеру' : undefined });
          await logEvent(session, { type: 'task_replaced', requestId: rid, clientKey, managerId, columnBefore, dealId, taskId,
            payload: { state, newTaskId: res.taskId, newDealId: res.dealId, dealMode: res.dealMode, oldClosed: closed } });
          return NextResponse.json({ ok: true, rolledBack: true, ...res, oldClosed: closed });
        }
        const res = await returnTask({ taskId, dealId, comment, authorId: session.bitrixUserId, authorName, files,
          // В окне отката «не задан — через 5 дней» — обещание держим и здесь.
          deadline: d ? `${d}T${t}:00+03:00` : alreadyOpen ? deadlineIso() : null });
        await logEvent(session, { type: 'task_returned', requestId: rid, clientKey, managerId, columnBefore, dealId, taskId, payload: { comment, deadline: d ? `${d} ${t}` : null, deadlineSet: res.deadline, commented: res.commented, ...(alreadyOpen ? { staleRollback: true } : {}) } });
        return NextResponse.json({ ok: true, ...res, alreadyOpen });
      }
      // «Принять и закрыть сделку»: причина = отказная стадия (те же, что у брака). Сначала проверяем
      // причину, потом принимаем задачу, потом брак + закрытие сделки (как «Сразу в брак»).
      // «Принять и отложить до…» (26.10): задача принята, сделка → «Больше ничего не нужно», заказчик скрыт до даты.
      const postponeUntil = typeof body.postponeUntil === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.postponeUntil) ? body.postponeUntil : null;
      if (postponeUntil) {
        if (comment.length < 3) return NextResponse.json({ error: 'Напишите, почему откладываем' }, { status: 400 });
        const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
        if (postponeUntil <= today) return NextResponse.json({ error: 'Дата должна быть в будущем' }, { status: 400 });
        const res = await acceptTask({ taskId, dealId, comment, authorId: session.bitrixUserId, closing: `заказчик отложен до ${postponeUntil.split('-').reverse().join('.')}`, files, authorName });
        const dealClosed = await postponeCustomer({ clientKey, dealId, until: postponeUntil, comment, session });
        await logEvent(session, { type: 'task_accepted_postponed', requestId: rid, clientKey, managerId, columnBefore, dealId, taskId,
          payload: { comment, until: postponeUntil, dealClosed, commented: res.commented } });
        return NextResponse.json({ ok: true, dealClosed, ...res });
      }
      const reason = typeof body.closeReason === 'string' && body.closeReason ? body.closeReason : null;
      const reasonLabel = brakReasonLabel(reason);
      if (reason && !reasonLabel) return NextResponse.json({ error: 'Выберите стадию закрытия' }, { status: 400 });
      const res = await acceptTask({ taskId, dealId, comment: comment || null, authorId: session.bitrixUserId, closing: reason === DO_NOT_TOUCH_REASON.value ? null : reasonLabel, files, authorName });
      let dealClosed: string | null = null;
      if (reason) {
        await markBrakNow({ clientKey, reason, comment: comment || null, session });
        // Брак — и на ключ самой сделки, если карточка другого ключа того же человека (см. dealClientKey).
        const dk = await dealClientKey(dealId);
        if (dk && dk !== clientKey) await markBrakNow({ clientKey: dk, reason, comment: comment || null, session });
        dealClosed = await closeDealAsLost({ dealId, clientKey, reason, comment: comment || null, authorId: session.bitrixUserId })
          .catch(e => { console.warn('[repeat-kanban] закрытие сделки при приёмке:', e instanceof Error ? e.message : e); return 'error'; });
      }
      // Сделка в отказе + сданная задача (10.11): «Принять задачу, вернуть в пул» — решение по отказу «недозвон», как на разборе.
      if (!reason && body.reviewDecision === 'no_answer') {
        await decideReview({ clientKey, dealId, decision: 'no_answer', reason: null, comment: comment || null, touchesDone: 0, session });
        await logEvent(session, { type: 'reject_reviewed', requestId: rid, clientKey, managerId, columnBefore, dealId, payload: { decision: 'no_answer', comment: comment || null, viaTaskAccept: taskId } });
      }
      await logEvent(session, { type: reason ? 'task_accepted_deal_closed' : 'task_accepted', requestId: rid, clientKey, managerId, columnBefore, dealId, taskId,
        payload: { comment: comment || null, reason, dealClosed, commented: res.commented } });
      return NextResponse.json({ ok: true, dealClosed, ...res });
    }

    if (body.action === 'create_task') {
      let comment = typeof body.text === 'string' ? body.text.trim() : '';
      // Массовая постановка (владелец 21.10): текста нет, есть шаблон — заполняем по заказчику.
      // 'auto' — шаблон по умолчанию для этого заказчика: юрлицу свой (24.12).
      if (!comment && (typeof body.templateId === 'number' || body.templateId === AUTO_TEMPLATE)) {
        const tpl = await getTemplate(typeof body.templateId === 'number' ? body.templateId : null, clientKey);
        if (tpl) comment = (await renderTemplate(tpl.body, { clientKey,
          // Массовая постановка со сменой менеджера — в тексте имя нового (22.12).
          managerId: typeof body.newManagerId === 'string' && /^\d{1,10}$/.test(body.newManagerId) ? body.newManagerId : managerId })).trim();
      }
      return NextResponse.json(await runTask(comment));
    }

    // Брак закрывает и открытые задачи заказчика в Битриксе (09.11, taskReview.ts: closeTasksOnBrak).
    const brakTask = () => closeTasksOnBrak({
      clientKey, authorId: session.bitrixUserId,
      reason: brakReasonLabel(body.reason),
      comment: typeof body.comment === 'string' ? body.comment : null,
    });

    if (body.action === 'review') {
      const decision = body.decision as ReviewDecision;
      if (!['brak', 'no_answer', 'return', 'postpone'].includes(decision)) return NextResponse.json({ error: 'Некорректное решение' }, { status: 400 });
      const dealId = Number(body.dealId);
      if (!Number.isInteger(dealId) || dealId <= 0) return NextResponse.json({ error: 'Нет сделки' }, { status: 400 });
      // «Отложить до…» (26.10): скрыть до даты, решение 'postpone' — после даты в пул, не на разбор.
      if (decision === 'postpone') {
        const until = String(body.until ?? '');
        const comment = typeof body.comment === 'string' ? body.comment : '';
        const dealClosed = await postponeCustomer({ clientKey, dealId, until, comment, session });
        await logEvent(session, { type: 'reject_reviewed', requestId: rid, clientKey, managerId, columnBefore, dealId, payload: { decision, until, comment, dealClosed } });
        return NextResponse.json({ ok: true, dealClosed });
      }
      await decideReview({
        clientKey, dealId, decision,
        reason: typeof body.reason === 'string' ? body.reason : null,
        comment: typeof body.comment === 'string' ? body.comment : null,
        touchesDone: Number(body.touchesDone) || 0, session,
      });
      // Брак → сделка закрывается и в Битриксе (22.10). Отказная уже закрыта — вернётся already_closed.
      const dealClosed = decision === 'brak'
        ? await closeDealAsLost({ dealId, clientKey, reason: String(body.reason ?? ''), comment: typeof body.comment === 'string' ? body.comment : null, authorId: session.bitrixUserId })
            .catch(e => { console.warn('[repeat-kanban] закрытие сделки при браке:', e instanceof Error ? e.message : e); return 'error' as const; })
        : null;
      const taskClosed = decision === 'brak' ? await brakTask() : null;
      await logEvent(session, { type: 'reject_reviewed', requestId: rid, clientKey, managerId, columnBefore, dealId,
        payload: { decision, reason: body.reason ?? null, comment: body.comment ?? null, attempts: Number(body.touchesDone) || 0, dealClosed, taskClosed } });
      // «Вернуть менеджеру» (21.10, сделка 263762: решение записалось, а сделка осталась в отказе и
      // задачи не было — менеджер ничего не видел): отказная сделка возвращается в первую стадию,
      // менеджеру — задача с комментарием РОПа; сделка открыта (3 попытки без дозвона) — только задача.
      if (decision === 'return') {
        const res = await runTask(typeof body.comment === 'string' ? body.comment.trim() : '');
        return NextResponse.json({ ok: true, ...res });
      }
      return NextResponse.json({ ok: true });
    }

    if (body.action === 'brak_now') {
      await markBrakNow({ clientKey, reason: String(body.reason ?? ''), comment: typeof body.comment === 'string' ? body.comment : null, session });
      // Открытая повторная сделка карточки закрывается в Битриксе в стадию по причине (22.10).
      const brakDealId = Number(body.dealId);
      const dealClosed = Number.isInteger(brakDealId) && brakDealId > 0
        ? await closeDealAsLost({ dealId: brakDealId, clientKey, reason: String(body.reason ?? ''), comment: typeof body.comment === 'string' ? body.comment : null, authorId: session.bitrixUserId })
            .catch(e => { console.warn('[repeat-kanban] закрытие сделки при браке:', e instanceof Error ? e.message : e); return 'error' as const; })
        : null;
      const taskClosed = await brakTask();
      await logEvent(session, { type: 'rejected_direct', requestId: rid, clientKey, managerId, columnBefore, dealId: brakDealId > 0 ? brakDealId : null,
        payload: { reason: body.reason, comment: body.comment ?? null, dealClosed, taskClosed } });
      return NextResponse.json({ ok: true, dealClosed, taskClosed });
    }

    if (body.action === 'decide_hide') {
      const accept = body.accept === true;
      const hideDeal = Number(body.dealId);
      const req = await decideHideRequest({ clientKey, accept, comment: typeof body.comment === 'string' ? body.comment : null, session, dealId: Number.isInteger(hideDeal) && hideDeal > 0 ? hideDeal : null });
      await logEvent(session, { type: accept ? 'hide_request_accepted' : 'hide_request_declined', requestId: rid, clientKey, managerId, columnBefore,
        payload: { until: req?.until, comment: req?.comment, by: req?.by } });
      return NextResponse.json({ ok: true });
    }

    if (body.action === 'unbrak') {
      await restoreFromBrak(clientKey, session);
      await logEvent(session, { type: 'reject_cleared', requestId: rid, clientKey, managerId, columnBefore });
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: 'Неизвестное действие' }, { status: 400 });
  } catch (e) {
    if (e instanceof TaskWindowError) return NextResponse.json({ error: e.message }, { status: e.status });
    if (e instanceof DealCreateError || e instanceof ReviewError || e instanceof TagError || e instanceof TaskReviewError) return NextResponse.json({ error: e.message }, { status: 400 });
    console.error('[repeat-kanban POST]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Не удалось выполнить действие' }, { status: 500 });
  }
}

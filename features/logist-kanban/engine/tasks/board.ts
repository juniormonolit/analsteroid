// Ответы чтения: доска (/v2/board), «мои» (/v2/my), задачи сделки (/v2/deal/{id}).
// Видимость — ТОЛЬКО logistScope/canSeeTask (engine/org/scope.ts), права на действия — canOf (mapper.ts).
import type { SessionUser } from '@/lib/auth/session';
import { canSeeTask, logistScope, type LogistScope } from '../org/scope';
import type {
  LogistBoardColumnKey, LogistBoardFilters, LogistBoardMetrics, LogistBoardResponse, LogistColumnData, LogistColumnKey,
  LogistDealOutcome, LogistDealResponse, LogistMyResponse, LogistPerson, LogistProjectRef, LogistTask, LogistView, LogistViewer,
} from './contract';
import { LOGIST_BOARD_COLUMNS, LOGIST_COLUMNS, LOGIST_DEAL_COLUMNS } from './contract';
import { boardColumnOf, canOf, median, onBoardInPeriod } from './mapper';
import { matchLogistQuery } from './search';
import { fetchRopNames } from '@/features/big-deals-kanban/engine/enrich';
import { loadLive, projectMap, type TaskCore } from './load';
import { loadHistory, mergeLive } from './history';
import { loadSectionProjects, ruleOf, sectionPersonMatch } from './sections';
import { workHoursBetween } from '../events/worktime';

export interface Viewer { scope: LogistScope; viewer: LogistViewer }

export async function viewerOf(session: SessionUser): Promise<Viewer> {
  const scope = await logistScope(session);
  return { scope, viewer: { bitrixId: scope.me, isLogist: scope.isLogist, isLogistLead: scope.isLogistLead, all: scope.all } };
}

/** Видимость. Запросы — canSeeTask (единая функция спеки). Задачи вне запросов — участник сам, «видит всё», или
 *  логист раздела (исполнитель у своих/дебиторки, постановщик у коррекции) — сам смотрящий или его подчинённый;
 *  зона продаж (менеджеры РОПа) их НЕ открывает: это не запросы менеджеров. */
export function visible(t: TaskCore, s: LogistScope): boolean {
  if (t.section !== 'request') {
    const me = s.me;
    if (s.all) return true;
    if (me && (t.logist?.id === me || t.manager?.id === me || t.accomplices.includes(me) || t.auditors.includes(me))) return true;
    return sectionPersonMatch(ruleOf(t.section).role, { responsibleId: t.logist?.id ?? null, createdBy: t.manager?.id ?? null }, s.logistIds);
  }
  return canSeeTask(s, {
    groupId: t.project.id || null, responsibleId: t.logist?.id ?? null, createdBy: t.manager?.id ?? null,
    accomplices: t.accomplices, auditors: t.auditors,
  });
}

export function withCan(t: TaskCore, s: LogistScope): LogistTask {
  // Строка поиска и цифры телефонов — только для фильтра на сервере, в ответ не уходят.
  const { search: _s, phones: _p, ...pub } = t; // eslint-disable-line @typescript-eslint/no-unused-vars
  return {
    ...pub,
    can: canOf(
      { groupId: t.project.id, status: t.bxStatus, responsibleId: t.logist?.id ?? null, createdBy: t.manager?.id ?? null, section: t.section },
      { me: s.me, all: s.all, isLogist: s.isLogist, isLogistLead: s.isLogistLead, groupIds: s.groupIds },
    ),
  };
}

// ── период ──────────────────────────────────────────────────────────────────

const DAY = 86400_000;
const mskDate = (ms: number) => new Date(ms + 3 * 3600_000).toISOString().slice(0, 10);
/** YYYY-MM-DD (МСК) → начало дня UTC ISO. */
export const mskStart = (d: string) => new Date(`${d}T00:00:00+03:00`).toISOString();

export function normPeriod(from?: string, to?: string): { from: string; to: string; fromIso: string; toIso: string } {
  const ok = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s));
  const t = ok(to) ? to! : mskDate(Date.now());
  let f = ok(from) ? from! : mskDate(Date.parse(mskStart(t)) - 6 * DAY);
  if (f > t) f = t;
  return { from: f, to: t, fromIso: mskStart(f), toIso: new Date(Date.parse(mskStart(t)) + DAY).toISOString() };
}

// ── разбор фильтров ─────────────────────────────────────────────────────────

const list = (sp: URLSearchParams, k: string) => sp.getAll(k).flatMap(v => v.split(',')).map(s => s.trim()).filter(Boolean);
const COLUMN_KEYS = new Set<string>(LOGIST_COLUMNS.map(c => c.key));

export function parseBoardFilters(sp: URLSearchParams): LogistBoardFilters & { view: LogistView } {
  const ids = (k: string) => list(sp, k).filter(x => /^\d{1,10}$/.test(x));
  const f: LogistBoardFilters & { view: LogistView } = { view: sp.get('view') === 'deals' ? 'deals' : 'board' };
  const projects = ids('project').map(Number);
  if (projects.length) f.projects = projects;
  const logists = ids('logist');
  if (logists.length) f.logists = logists;
  const managers = ids('manager');
  if (managers.length) f.managers = managers;
  const statuses = list(sp, 'status').filter(x => COLUMN_KEYS.has(x)) as LogistColumnKey[];
  if (statuses.length) f.statuses = statuses;
  const from = sp.get('from'), to = sp.get('to'), q = sp.get('q');
  if (from) f.from = from;
  if (to) f.to = to;
  if (q?.trim()) f.q = q.trim().slice(0, 200);
  return f;
}

/** Фильтры доски. Проект, логист и поиск — ко всем колонкам (логист у не-запросов — тот, по чьему правилу задача на
 *  доске: исполнитель, а у коррекции — постановщик); менеджер и статус — только к запросам (у остальных колонок нет
 *  менеджера-постановщика и колонок по статусу). */
function passes(t: TaskCore, f: LogistBoardFilters, rops: ReadonlyMap<string, string> = new Map()): boolean {
  const req = t.section === 'request';
  if (f.projects?.length && !f.projects.includes(t.project.id)) return false;
  if (f.logists?.length && !logistsOf(t).some(p => f.logists!.includes(p.id))) return false;
  if (req && f.managers?.length && !(t.manager && f.managers.includes(t.manager.id))) return false;
  if (req && f.statuses?.length && !f.statuses.includes(t.column)) return false;
  if (f.q && !matchLogistQuery(t, f.q, t.manager ? rops.get(t.manager.id) ?? null : null)) return false;
  return true;
}

/** Логист задачи для фильтра и вариантов: у запроса — исполнитель, у остальных — по правилу раздела. */
function logistsOf(t: TaskCore): LogistPerson[] {
  const role = t.section === 'request' ? 'responsible' : ruleOf(t.section).role;
  return [...(role !== 'creator' ? [t.logist] : []), ...(role !== 'responsible' ? [t.manager] : [])].filter((x): x is LogistPerson => !!x);
}

const byNewest = (a: TaskCore, b: TaskCore) => b.createdAt.localeCompare(a.createdAt);
const peopleOf = (xs: (LogistPerson | null)[]) => [...new Map(xs.filter((x): x is LogistPerson => !!x).map(p => [p.id, p])).values()]
  .sort((a, b) => a.name.localeCompare(b.name, 'ru'));

// ── доска ───────────────────────────────────────────────────────────────────

export async function buildBoard(v: Viewer, f: LogistBoardFilters & { view: LogistView }): Promise<LogistBoardResponse> {
  const period = normPeriod(f.from, f.to);
  const [live, projects, sections] = await Promise.all([loadLive(), projectMap(), loadSectionProjects()]);
  const groupIds = [...projects.keys()];
  // История: закрытые запросы, которые попадают в период хоть чем-то (закрыты / поставлены / исход сделки) —
  // колонки «Завершены» и вкладка «Сделки» берут своё, плитки — всё.
  const hist = await loadHistory({ groupIds, touchedFrom: period.fromIso, touchedTo: period.toIso }, projects)
    .catch(e => { console.warn('[logist-v2] история недоступна:', e instanceof Error ? e.message : e); return [] as TaskCore[]; });
  const all = mergeLive(live.tasks, hist).filter(t => visible(t, v.scope));
  const inPeriod = (iso: string | null | undefined) => !!iso && iso >= period.fromIso && iso < period.toIso;
  const extraProjects: LogistProjectRef[] = (['own', 'debt', 'couriers', 'correction'] as const).flatMap(k => sections[k]);
  const options = {
    projects: [
      ...[...projects.values()].filter(p => all.some(t => t.project.id === p.id) || v.scope.all || v.scope.groupIds.has(p.id)).map(p => ({ ...p, section: 'request' as const })),
      ...extraProjects.filter(p => all.some(t => t.project.id === p.id && t.section !== 'request')),
    ],
    logists: peopleOf(all.flatMap(logistsOf)),
    managers: peopleOf(all.filter(t => t.section === 'request').map(t => t.manager)),
  };
  // РОП менеджера — для поиска «по РОПу» (оргструктура, кэш 10 мин); без строки поиска не читаем.
  const rops = f.q ? await fetchRopNames() : new Map<string, string>();
  const rows = all.filter(t => passes(t, f, rops));
  const requests = rows.filter(t => t.section === 'request');
  let columns: LogistColumnData<LogistBoardColumnKey>[] | LogistColumnData<LogistDealOutcome>[];
  if (f.view === 'deals') {
    columns = LOGIST_DEAL_COLUMNS.map(c => {
      const ts = requests.filter(t => t.deal?.outcome === c.key && inPeriod(t.deal.outcomeAt)).sort(byNewest);
      return { key: c.key, title: c.title, count: ts.length, tasks: ts.map(t => withCan(t, v.scope)) };
    });
  } else {
    const by = new Map<LogistBoardColumnKey, TaskCore[]>();
    for (const t of rows) {
      if (!onBoardInPeriod(t, inPeriod)) continue;
      const k = boardColumnOf(t);
      const list = by.get(k);
      if (list) list.push(t); else by.set(k, [t]);
    }
    columns = LOGIST_BOARD_COLUMNS.map(c => {
      const ts = (by.get(c.key) ?? []).sort(byNewest);
      return { key: c.key, title: c.title, count: ts.length, tasks: ts.map(t => withCan(t, v.scope)) };
    });
  }
  return {
    view: f.view, columns, metrics: boardMetrics(requests, period.fromIso, period.toIso),
    filters: { ...f, from: period.from, to: period.to }, options, viewer: v.viewer, sections,
    snapshotAt: new Date(live.at).toISOString(), stale: live.stale,
  };
}

// ── плитки ──────────────────────────────────────────────────────────────────

/** Плитки над доской — по ЗАПРОСАМ среза (фильтры уже применены), период — [fromIso, toIso).
 *  Определения (они же в подсказках плиток и в спеке):
 *   • Новые задачи — поставлены в периоде;
 *   • Возобновлённые — в периоде вернулись в работу после ответа («ждёт контроля» → открыта) или после закрытия;
 *   • Скорость взятия — медиана рабочих часов от постановки до начала выполнения (DATE_START / первый переход «в работу»),
 *     по задачам, поставленным в периоде;
 *   • Скорость ответа — медиана рабочих часов от постановки до первого ответа-результата (первый переход «ждёт контроля»),
 *     по задачам, поставленным в периоде;
 *   • Скорость выполнения — медиана рабочих часов от постановки до закрытия, по задачам, закрытым в периоде;
 *   • Сумма продаж — сумма sa.deals.amount сделок запросов, проданных в периоде (каждая сделка один раз). */
export function boardMetrics(requests: readonly TaskCore[], fromIso: string, toIso: string): LogistBoardMetrics {
  const inP = (iso: string | null | undefined) => !!iso && iso >= fromIso && iso < toIso;
  const created = requests.filter(t => inP(t.createdAt));
  const hours = (xs: readonly TaskCore[], end: (t: TaskCore) => string | null | undefined) =>
    xs.flatMap(t => { const e = end(t); return e && e >= t.createdAt ? [workHoursBetween(t.createdAt, e)] : []; });
  const take = hours(created, t => t.cycles.startedAt);
  const answer = hours(created, t => t.cycles.firstAnswerAt);
  const done = hours(requests.filter(t => t.bxStatus === 5 && inP(t.closedAt)), t => t.closedAt);
  const sold = new Map<number, number | null>();
  for (const t of requests) {
    if (t.deal?.outcome === 'sold' && inP(t.deal.outcomeAt)) sold.set(t.deal.id, t.deal.soldAmount ?? t.deal.amount ?? null);
  }
  const amounts = [...sold.values()].filter((x): x is number => x != null);
  return {
    created: created.length,
    reopened: requests.filter(t => inP(t.cycles.reopenedAt)).length,
    takeHours: median(take), takeN: take.length,
    answerHours: median(answer), answerN: answer.length,
    doneHours: median(done), doneN: done.length,
    salesSum: amounts.length ? amounts.reduce((a, b) => a + b, 0) : sold.size ? null : 0,
    salesDeals: sold.size,
  };
}

// ── «мои» (менеджер) ────────────────────────────────────────────────────────

export async function buildMy(v: Viewer, days: number): Promise<LogistMyResponse> {
  const d = Math.min(365, Math.max(1, Math.round(days) || 90));
  const me = v.scope.me;
  const empty = { new: 0, in_work: 0, control: 0, done: 0, waitingMe: 0 };
  if (!me) return { tasks: [], days: d, counts: empty, viewer: v.viewer };
  const [live, projects] = await Promise.all([loadLive(), projectMap()]);
  const since = new Date(Date.now() - d * DAY).toISOString();
  const hist = await loadHistory({ groupIds: [...projects.keys()], createdBy: me, closedFrom: since }, projects)
    .catch(e => { console.warn('[logist-v2] история недоступна:', e instanceof Error ? e.message : e); return [] as TaskCore[]; });
  const tasks = mergeLive(live.tasks.filter(t => t.section === 'request' && t.manager?.id === me), hist)
    .filter(t => visible(t, v.scope))
    .filter(t => t.column !== 'done' || (t.closedAt ?? '') >= since)
    .sort(byNewest);
  const counts = { ...empty };
  for (const t of tasks) {
    counts[t.column]++;
    if (t.waitingManager || t.column === 'control') counts.waitingMe++;
  }
  return { tasks: tasks.map(t => withCan(t, v.scope)), days: d, counts, viewer: v.viewer };
}

// ── задачи сделки ───────────────────────────────────────────────────────────

export async function buildDeal(v: Viewer, dealId: number): Promise<LogistDealResponse> {
  const [live, projects] = await Promise.all([loadLive(), projectMap()]);
  const hist = await loadHistory({ groupIds: [...projects.keys()], dealId }, projects)
    .catch(e => { console.warn('[logist-v2] история недоступна:', e instanceof Error ? e.message : e); return [] as TaskCore[]; });
  const all = mergeLive(live.tasks.filter(t => t.section === 'request' && t.deal?.id === dealId), hist);
  const shown = all.filter(t => visible(t, v.scope)).sort(byNewest);
  return { dealId, tasks: shown.map(t => withCan(t, v.scope)), hidden: all.length - shown.length, viewer: v.viewer };
}

// Ответы чтения: доска (/v2/board), «мои» (/v2/my), задачи сделки (/v2/deal/{id}).
// Видимость — ТОЛЬКО logistScope/canSeeTask (engine/org/scope.ts), права на действия — canOf (mapper.ts).
import type { SessionUser } from '@/lib/auth/session';
import { canSeeTask, logistScope, type LogistScope } from '../org/scope';
import type {
  LogistBoardFilters, LogistBoardResponse, LogistColumnData, LogistColumnKey, LogistDealOutcome, LogistDealResponse,
  LogistMyResponse, LogistPerson, LogistTask, LogistView, LogistViewer,
} from './contract';
import { LOGIST_COLUMNS, LOGIST_DEAL_COLUMNS } from './contract';
import { canOf, matchesQuery } from './mapper';
import { loadLive, projectMap, type TaskCore } from './load';
import { loadHistory, mergeLive } from './history';

export interface Viewer { scope: LogistScope; viewer: LogistViewer }

export async function viewerOf(session: SessionUser): Promise<Viewer> {
  const scope = await logistScope(session);
  return { scope, viewer: { bitrixId: scope.me, isLogist: scope.isLogist, isLogistLead: scope.isLogistLead, all: scope.all } };
}

export function visible(t: TaskCore, s: LogistScope): boolean {
  return canSeeTask(s, {
    groupId: t.project.id || null, responsibleId: t.logist?.id ?? null, createdBy: t.manager?.id ?? null,
    accomplices: t.accomplices, auditors: t.auditors,
  });
}

export function withCan(t: TaskCore, s: LogistScope): LogistTask {
  return {
    ...t,
    can: canOf(
      { groupId: t.project.id, status: t.bxStatus, responsibleId: t.logist?.id ?? null, createdBy: t.manager?.id ?? null },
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

function passes(t: TaskCore, f: LogistBoardFilters): boolean {
  if (f.projects?.length && !f.projects.includes(t.project.id)) return false;
  if (f.logists?.length && !(t.logist && f.logists.includes(t.logist.id))) return false;
  if (f.managers?.length && !(t.manager && f.managers.includes(t.manager.id))) return false;
  if (f.statuses?.length && !f.statuses.includes(t.column)) return false;
  if (f.q && !matchesQuery(f.q, {
    id: t.id, dealId: t.deal?.id ?? null,
    haystack: [t.title.raw, t.client ?? '', t.logist?.name ?? '', t.manager?.name ?? '', t.deal?.title ?? ''],
  })) return false;
  return true;
}

const byNewest = (a: TaskCore, b: TaskCore) => b.createdAt.localeCompare(a.createdAt);
const peopleOf = (xs: (LogistPerson | null)[]) => [...new Map(xs.filter((x): x is LogistPerson => !!x).map(p => [p.id, p])).values()]
  .sort((a, b) => a.name.localeCompare(b.name, 'ru'));

// ── доска ───────────────────────────────────────────────────────────────────

export async function buildBoard(v: Viewer, f: LogistBoardFilters & { view: LogistView }): Promise<LogistBoardResponse> {
  const period = normPeriod(f.from, f.to);
  const [live, projects] = await Promise.all([loadLive(), projectMap()]);
  const groupIds = [...projects.keys()];
  const hist = await loadHistory(f.view === 'deals'
    ? { groupIds, outcomeFrom: period.fromIso, outcomeTo: period.toIso, closedOnly: false }
    : { groupIds, closedFrom: period.fromIso, closedTo: period.toIso }, projects)
    .catch(e => { console.warn('[logist-v2] история недоступна:', e instanceof Error ? e.message : e); return [] as TaskCore[]; });
  const all = mergeLive(live.tasks, hist).filter(t => visible(t, v.scope));
  const inPeriod = (iso: string | null) => !!iso && iso >= period.fromIso && iso < period.toIso;
  const options = {
    projects: [...projects.values()].filter(p => all.some(t => t.project.id === p.id) || v.scope.all || v.scope.groupIds.has(p.id)),
    logists: peopleOf(all.map(t => t.logist)),
    managers: peopleOf(all.map(t => t.manager)),
  };
  const rows = all.filter(t => passes(t, f));
  let columns: LogistColumnData<LogistColumnKey>[] | LogistColumnData<LogistDealOutcome>[];
  if (f.view === 'deals') {
    columns = LOGIST_DEAL_COLUMNS.map(c => {
      const ts = rows.filter(t => t.deal?.outcome === c.key && inPeriod(t.deal.outcomeAt)).sort(byNewest);
      return { key: c.key, title: c.title, count: ts.length, tasks: ts.map(t => withCan(t, v.scope)) };
    });
  } else {
    columns = LOGIST_COLUMNS.map(c => {
      const ts = rows.filter(t => t.column === c.key && (c.key !== 'done' || inPeriod(t.closedAt))).sort(byNewest);
      return { key: c.key, title: c.title, count: ts.length, tasks: ts.map(t => withCan(t, v.scope)) };
    });
  }
  return {
    view: f.view, columns, filters: { ...f, from: period.from, to: period.to }, options, viewer: v.viewer,
    snapshotAt: new Date(live.at).toISOString(), stale: live.stale,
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
  const tasks = mergeLive(live.tasks.filter(t => t.manager?.id === me), hist)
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
  const all = mergeLive(live.tasks.filter(t => t.deal?.id === dealId), hist);
  const shown = all.filter(t => visible(t, v.scope)).sort(byNewest);
  return { dealId, tasks: shown.map(t => withCan(t, v.scope)), hidden: all.length - shown.length, viewer: v.viewer };
}

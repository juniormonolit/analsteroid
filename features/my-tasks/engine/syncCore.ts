// Ядро полной синхронизации задач Битрикса (MY_TASKS_SPEC.md, «Синхронизация»). Чистые функции — разбор ответа
// tasks.task.list, команды batch и учёт переносов срока; БД и расписание — lib/jobs/myTasksSync.ts.
//
// Две выборки:
//  • тик — tasks.task.list по `>=CHANGED_DATE` (водяной знак − запас), постранично;
//  • сверка (первая заливка и раз в сутки ночью) — ДИАПАЗОНАМИ ID по 50: `>=ID a`, `<ID a+50` гарантирует ≤ 50 задач
//    на странице без медленного OFFSET; batch из 50 таких команд = 2500 id за один HTTP-запрос. Задача, которая есть у
//    нас, но не пришла в своём диапазоне, — удалена (или вебхук её больше не видит) → is_deleted.

export const PAGE = 50;
export const RANGES_PER_BATCH = 50;

export const LIST_SELECT = [
  'ID', 'TITLE', 'STATUS', 'GROUP_ID', 'RESPONSIBLE_ID', 'CREATED_BY', 'ACCOMPLICES', 'AUDITORS', 'DEADLINE',
  'CREATED_DATE', 'CHANGED_DATE', 'CHANGED_BY', 'CLOSED_DATE', 'PRIORITY', 'TASK_CONTROL', 'UF_CRM_TASK',
] as const;

export interface SyncedTask {
  taskId: number;
  title: string;
  status: number;
  groupId: number | null;
  groupName: string | null;
  responsibleId: number | null;
  responsibleName: string | null;
  createdBy: number | null;
  creatorName: string | null;
  accomplices: number[];
  auditors: number[];
  deadlineAt: string | null;
  createdAt: string | null;
  changedAt: string | null;
  changedBy: number | null;
  closedAt: string | null;
  priority: number;
  taskControl: boolean;
  dealId: number | null;
}

const num = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const ids = (v: unknown): number[] =>
  [...new Set((Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : []).map(Number).filter(n => Number.isInteger(n) && n > 0))];
const iso = (v: unknown): string | null => {
  if (v == null || v === '') return null;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};
const yes = (v: unknown) => v === true || v === 'Y' || v === 'y' || v === 1 || v === '1';
const nameOf = (v: unknown): string | null => {
  const n = (v as { name?: unknown } | null)?.name;
  return typeof n === 'string' && n.trim() ? n.trim() : null;
};

/** Сделка из UF_CRM_TASK (['D_123', 'C_5']) — первая привязка к сделке. */
export function dealOf(v: unknown): number | null {
  const arr = Array.isArray(v) ? v : [];
  for (const x of arr) {
    const m = /^D_(\d+)$/.exec(String(x));
    if (m) return Number(m[1]);
  }
  return null;
}

/** Одна задача из ответа tasks.task.list (ключи camelCase; объекты responsible/creator/group — с именами). */
export function parseTask(raw: unknown): SyncedTask | null {
  const t = raw as Record<string, unknown> | null;
  const taskId = num(t?.id ?? t?.ID);
  if (!t || !taskId) return null;
  const status = Number(t.status ?? t.realStatus);
  if (!Number.isInteger(status) || status < 1 || status > 7) return null;
  const pr = Number(t.priority);
  return {
    taskId,
    title: String(t.title ?? '').slice(0, 500),
    status,
    groupId: num(t.groupId),
    groupName: nameOf(t.group),
    responsibleId: num(t.responsibleId),
    responsibleName: nameOf(t.responsible),
    createdBy: num(t.createdBy),
    creatorName: nameOf(t.creator),
    accomplices: ids(t.accomplices),
    auditors: ids(t.auditors),
    deadlineAt: iso(t.deadline),
    createdAt: iso(t.createdDate),
    changedAt: iso(t.changedDate),
    changedBy: num(t.changedBy),
    closedAt: iso(t.closedDate),
    priority: pr === 0 || pr === 2 ? pr : 1,
    taskControl: yes(t.taskControl),
    dealId: dealOf(t.ufCrmTask),
  };
}

export function parsePage(page: unknown): SyncedTask[] {
  const tasks = (page as { tasks?: unknown[] } | null)?.tasks ?? [];
  return (Array.isArray(tasks) ? tasks : []).map(parseTask).filter((x): x is SyncedTask => !!x);
}

const selectParams = (p: URLSearchParams) => LIST_SELECT.forEach((f, i) => p.set(`select[${i}]`, f));

/** Команда batch: задачи с ID в [from, from+PAGE). Страница гарантированно ≤ 50 — одна страница. */
export function rangeCommand(from: number): string {
  const p = new URLSearchParams();
  p.set('filter[>=ID]', String(from));
  p.set('filter[<ID]', String(from + PAGE));
  selectParams(p);
  p.set('order[ID]', 'asc');
  p.set('start', '0');
  return `tasks.task.list?${p.toString()}`;
}

/** Команды одного batch сверки: диапазоны с fromId, всего RANGES_PER_BATCH × 50 id. Ключ — r<начало диапазона>. */
export function rangeBatch(fromId: number, ranges: number = RANGES_PER_BATCH): Record<string, string> {
  const cmd: Record<string, string> = {};
  for (let i = 0; i < ranges; i++) {
    const from = fromId + i * PAGE;
    cmd[`r${from}`] = rangeCommand(from);
  }
  return cmd;
}

/** Битрикс ждёт дату в часовом поясе портала — отдаём МСК с явным смещением. */
export function bxDate(ms: number): string {
  const d = new Date(ms + 3 * 3600_000);
  return `${d.toISOString().slice(0, 19)}+03:00`;
}

/** Параметры страницы тика: изменённые с `since`, по возрастанию CHANGED_DATE, затем ID. */
export function changedParams(sinceMs: number, start: number): Record<string, unknown> {
  return {
    filter: { '>=CHANGED_DATE': bxDate(sinceMs) },
    select: [...LIST_SELECT],
    order: { CHANGED_DATE: 'asc', ID: 'asc' },
    start,
  };
}

/** Параметры tasks.task.list по списку id (≤ 50 — одна страница): события вебхука и догон. */
export function idsParams(ids: number[]): Record<string, unknown> {
  return { filter: { ID: ids.slice(0, PAGE) }, select: [...LIST_SELECT], order: { ID: 'asc' }, start: 0 };
}

/** Перенос срока: был срок и он сдвинулся больше чем на минуту (снятие и первая постановка срока — не перенос). */
export function deadlineMoved(prev: string | null, next: string | null): boolean {
  if (!prev || !next) return false;
  return Math.abs(Date.parse(prev) - Date.parse(next)) >= 60_000;
}

export interface PrevRow { deadlineAt: string | null; deadlineMoves: number; deadlineMovesByExecutor: number }
export interface MoveEvent { taskId: number; oldDeadline: string; newDeadline: string; changedBy: number | null; responsibleId: number | null; byExecutor: boolean; changedAt: string | null }

/** Сравнить пришедшие задачи с тем, что у нас: какие переносы срока записать в журнал.
 *  «Исполнитель перенёс» — последним задачу менял исполнитель (CHANGED_BY = RESPONSIBLE_ID); список не отдаёт автора
 *  именно поля DEADLINE, поэтому это приближение (уточнение — tasks.task.history.list в карточке, MVP-2). */
export function detectMoves(incoming: SyncedTask[], prev: Map<number, PrevRow>): MoveEvent[] {
  const out: MoveEvent[] = [];
  for (const t of incoming) {
    const p = prev.get(t.taskId);
    if (!p || !deadlineMoved(p.deadlineAt, t.deadlineAt)) continue;
    out.push({
      taskId: t.taskId, oldDeadline: p.deadlineAt!, newDeadline: t.deadlineAt!,
      changedBy: t.changedBy, responsibleId: t.responsibleId,
      byExecutor: !!t.changedBy && t.changedBy === t.responsibleId,
      changedAt: t.changedAt,
    });
  }
  return out;
}

/** Удалённые в диапазоне: id, что у нас есть (не удалены) в [from, to), но не пришли в ответе. */
export function missingInRange(known: number[], got: Set<number>, from: number, toExcl: number): number[] {
  return known.filter(id => id >= from && id < toExcl && !got.has(id));
}

// ── Управляемая сверка (lib/jobs/myTasksSync.ts) ──────────────────────────────────────────────────────────────────

const DEFAULT_BATCHES_PER_TICK = 5;
const NIGHT_BATCHES_PER_TICK = 40;
const SWEEP_EVERY_MS = 20 * 3600_000;

export type SweepMode = 'off' | 'run' | 'nightly';
export interface SweepState { mode: string | null; cursor: string | null; from: string | null; to: string | null; perTick: string | null; lastSweepAt: string | null }
export interface SweepPlan { mode: 'run' | 'nightly'; from: number; to: number; batches: number; fullPass: boolean }

/** Что делать сверке в этом тике. Чистая — для тестов. maxId — последний id портала. */
export function planSweep(s: SweepState, now: number, maxId: number, polite: boolean): SweepPlan | null {
  const mode = (s.mode ?? 'off').trim();
  const num = (v: string | null) => (v != null && v.trim() !== '' && Number.isFinite(Number(v)) ? Math.max(1, Math.floor(Number(v))) : null);
  if (mode === 'run') {
    const startFrom = num(s.from) ?? 1;
    const to = Math.min(num(s.to) ?? maxId, maxId);
    const from = num(s.cursor) ?? startFrom;
    const batches = num(s.perTick) ?? DEFAULT_BATCHES_PER_TICK;
    return { mode: 'run', from, to, batches, fullPass: startFrom <= 1 && to >= maxId };
  }
  if (mode === 'nightly') {
    if (polite) return null;
    const last = s.lastSweepAt ? Date.parse(s.lastSweepAt) : 0;
    const cursor = num(s.cursor);
    if (!cursor && now - last < SWEEP_EVERY_MS) return null;
    return { mode: 'nightly', from: cursor ?? 1, to: maxId, batches: NIGHT_BATCHES_PER_TICK, fullPass: true };
  }
  return null;
}

// ── События вебхука (events.ts) ──────────────────────────────────────────────────────────────────────────────────

export type MyTaskEvent = 'ONTASKADD' | 'ONTASKUPDATE' | 'ONTASKCOMMENTADD' | 'ONTASKDELETE';

/** Включён ли синк (события и тик): те же правила, что у фоновых задач (instrumentation.ts), ключ myTasksSync. */
export function myTasksSyncEnabled(env: Record<string, string | undefined>): boolean {
  if (env.NODE_ENV !== 'production' && env.RUN_JOBS_LOCALLY !== '1') return false;
  if (env.DISABLE_BACKGROUND_JOBS !== '1') return true;
  return (env.BACKGROUND_JOBS_ALLOW ?? '').split(',').map(s => s.trim()).includes('myTasksSync');
}

/** Разделить пачку событий: кому нужен REST, у кого только комментарий, кого удаляли. */
export function splitBatch(batch: [number, Set<MyTaskEvent>][]): { fetch: number[]; commentOnly: number[]; deleted: Set<number> } {
  const fetch: number[] = [], commentOnly: number[] = [];
  const deleted = new Set<number>();
  for (const [id, ev] of batch) {
    if (ev.has('ONTASKDELETE')) deleted.add(id);
    if (ev.size === 1 && ev.has('ONTASKCOMMENTADD')) commentOnly.push(id);
    else fetch.push(id);
  }
  return { fetch, commentOnly, deleted };
}

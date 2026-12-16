// Живое чтение задач-запросов логистам из REST Битрикса со снимком (образец — big-deals-kanban/engine/load.ts).
//
// Что в снимке: ОТКРЫТЫЕ задачи проектов снабжения (logist_queues.group_id) + закрытые за последние LIVE_CLOSED_DAYS
// (копия sa.bitrix_task_current отстаёт до 5 мин и бывали дыры — свежезакрытые берём из REST). Старше — history.ts.
// Свежий FRESH_MS (2,5 мин), старше — отдаём как есть (stale) и пересобираем в фоне.
//
// Снимок живёт ТОЛЬКО в памяти процесса, в Redis его не кладём: в нём заголовки (адреса, бывают телефоны клиентов),
// названия сделок и тексты результатов (спека v2: «названия задач не писать в логи и бота»). Холодный старт —
// синхронная пересборка (несколько секунд). В логи — только количества и id.
import { systemDb, analyticsDb } from '@/lib/db/clients';
import { bx } from '@/lib/bitrix/notify';
import { bxBatch, taskWebhook, type BatchCmd } from '@/features/big-deals-kanban/engine/rest';
import { dealIdOf, fetchDeals, loadNames, personOf, rememberName } from '@/features/big-deals-kanban/engine/enrich';
import type { BigDealInfo } from '@/features/big-deals-kanban/engine/types';
import type { LogistDealOutcome, LogistProjectRef, LogistResult, LogistTask } from './contract';
import { columnOf, cyclesOf, isClosed, normStatus, parseTitle, waitingManagerOf, type ChatTailMsg, type StatusMove } from './mapper';
import { onLogistTaskChanged, type LogistTaskChange } from '../events/hooks';

/** Задача без прав смотрящего — `can` считается на запрос (canOf). */
export type TaskCore = Omit<LogistTask, 'can'>;

export const TASK_SELECT = [
  'ID', 'TITLE', 'STATUS', 'REAL_STATUS', 'SUB_STATUS', 'GROUP_ID', 'RESPONSIBLE_ID', 'CREATED_BY', 'AUDITORS', 'ACCOMPLICES',
  'TASK_CONTROL', 'CREATED_DATE', 'CHANGED_DATE', 'CLOSED_DATE', 'DEADLINE', 'ACTIVITY_DATE', 'UF_CRM_TASK', 'CHAT_ID',
];
const LIVE_CLOSED_DAYS = 3;
const FRESH_MS = 150_000;
const PROJECTS_TTL = 5 * 60_000;
const DB_TIMEOUT_MS = 8000;

/** Не ждать БД дольше ms: снимок важнее циклов/исходов (они null — UI показывает «—»). */
export function withTimeout<T>(p: Promise<T | null>, ms: number, label: string): Promise<T | null> {
  return Promise.race([p, new Promise<null>(r => setTimeout(() => { r(null); }, ms).unref?.())]).then(v => {
    if (v === null) console.warn(`[logist-v2] ${label}: нет ответа БД за ${ms} мс или недоступна`);
    return v;
  });
}

export interface RawTask {
  id: string; title?: string; status?: string; realStatus?: string; subStatus?: string; groupId?: string;
  responsibleId?: string; createdBy?: string; auditors?: string[]; accomplices?: string[]; taskControl?: string;
  createdDate?: string; changedDate?: string | null; closedDate?: string | null; deadline?: string | null;
  activityDate?: string | null; ufCrmTask?: string[] | null; chatId?: string | number | null;
  creator?: { id: string; name: string }; responsible?: { id: string; name: string };
}

const iso = (s: string | Date | null | undefined) => {
  if (!s) return null;
  const d = new Date(s);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
};

export function taskUrl(groupId: number, id: number): string {
  let origin = 'https://td.monolit-crm.ru';
  try { origin = new URL(taskWebhook()).origin; } catch { /* локально без вебхука */ }
  return groupId ? `${origin}/workgroups/group/${groupId}/tasks/task/view/${id}/` : `${origin}/company/personal/user/0/tasks/task/view/${id}/`;
}
export function dealUrl(id: number): string {
  let origin = 'https://td.monolit-crm.ru';
  try { origin = new URL(taskWebhook()).origin; } catch { /* локально */ }
  return `${origin}/crm/deal/details/${id}/`;
}

// ── проекты (очереди снабжения) ─────────────────────────────────────────────

let projectsCache: { at: number; list: LogistProjectRef[] } | null = null;

/** Активные проекты снабжения: logist_queues (посев из Панели снабжения + ручные). */
export async function loadProjects(): Promise<LogistProjectRef[]> {
  if (projectsCache && Date.now() - projectsCache.at < PROJECTS_TTL) return projectsCache.list;
  const r = await systemDb().query<{ group_id: number; name: string; region: string | null }>(
    'SELECT group_id, name, region FROM logist_queues WHERE active ORDER BY sort, name');
  const list = r.rows.map(x => ({ id: Number(x.group_id), name: x.name, region: x.region }));
  projectsCache = { at: Date.now(), list };
  return list;
}

export async function projectMap(): Promise<Map<number, LogistProjectRef>> {
  return new Map((await loadProjects()).map(p => [p.id, p]));
}

// ── REST: выборка ───────────────────────────────────────────────────────────

async function listTasks(filters: Record<string, Record<string, unknown>>): Promise<RawTask[]> {
  const cmd = (f: Record<string, unknown>, start: number): BatchCmd => ({
    method: 'tasks.task.list', params: { filter: f, select: TASK_SELECT, order: { ID: 'asc' }, start },
  });
  const first: Record<string, BatchCmd> = {};
  for (const [k, f] of Object.entries(filters)) first[k] = cmd(f, 0);
  const r1 = await bxBatch<{ tasks: RawTask[] }>(taskWebhook(), first);
  const all: RawTask[] = Object.values(r1.result).flatMap(p => p?.tasks ?? []);
  const rest: Record<string, BatchCmd> = {};
  for (const [k, f] of Object.entries(filters)) {
    const total = Number(r1.total[k] ?? 0);
    for (let s = 50; s < total; s += 50) rest[`${k}_${s}`] = cmd(f, s);
  }
  if (Object.keys(rest).length) {
    const r2 = await bxBatch<{ tasks: RawTask[] }>(taskWebhook(), rest);
    all.push(...Object.values(r2.result).flatMap(p => p?.tasks ?? []));
  }
  const seen = new Map<string, RawTask>();
  for (const t of all) seen.set(String(t.id), t);
  return [...seen.values()];
}

export async function fetchLiveRaw(groupIds: readonly number[]): Promise<RawTask[]> {
  const closedSince = new Date(Date.now() - LIVE_CLOSED_DAYS * 86400_000).toISOString();
  const filters: Record<string, Record<string, unknown>> = {};
  for (const g of groupIds) {
    filters[`o${g}`] = { GROUP_ID: g, '<REAL_STATUS': 5 };
    filters[`c${g}`] = { GROUP_ID: g, '>=REAL_STATUS': 5, '>=CLOSED_DATE': closedSince };
  }
  return listTasks(filters);
}

/** Одна задача (для карточки и действий). null — нет в Битриксе. */
export async function fetchRawTask(taskId: number, extra: string[] = []): Promise<(RawTask & { description?: string }) | null> {
  const body = await bx(taskWebhook(), 'tasks.task.get', { taskId, select: [...TASK_SELECT, ...extra] }) as { result?: { task?: RawTask & { description?: string } } };
  const t = body.result?.task;
  return t?.id ? t : null;
}

// ── обогащение ──────────────────────────────────────────────────────────────

/** Исход сделок по sa.deals: sold_at → sold, lost_at без sold_at → lost. null — БД недоступна. */
export async function fetchOutcomes(dealIds: number[]): Promise<Map<number, { outcome: LogistDealOutcome; at: string | null }> | null> {
  const out = new Map<number, { outcome: LogistDealOutcome; at: string | null }>();
  const ids = [...new Set(dealIds.filter(x => x > 0))];
  if (!ids.length) return out;
  try {
    const r = await analyticsDb().query<{ deal_id: string; sold_at: Date | null; lost_at: Date | null }>(
      `SELECT deal_id::text AS deal_id, sold_at, lost_at FROM sa.deals
        WHERE deal_id = ANY($1::bigint[]) AND (sold_at IS NOT NULL OR lost_at IS NOT NULL)`, [ids]);
    for (const x of r.rows) out.set(Number(x.deal_id), { outcome: x.sold_at ? 'sold' : 'lost', at: iso(x.sold_at ?? x.lost_at) });
    return out;
  } catch (e) {
    console.warn('[logist-v2] sa.deals недоступна:', e instanceof Error ? e.message : e);
    return null;
  }
}

/** Переходы статуса из событий Битрикса (ONTASKUPDATE prev/task/changed, сверено в big-brother 25.11). null — недоступно. */
export async function fetchStatusMoves(taskIds: number[], sinceIso: string): Promise<Map<number, StatusMove[]> | null> {
  const out = new Map<number, StatusMove[]>();
  if (!taskIds.length) return out;
  try {
    const r = await analyticsDb().query<{ task_id: string; at: Date; f: string | null; t: string | null }>(
      `SELECT p.task_id::text, p.received_at AS at,
              coalesce(p.payload#>>'{prev,REAL_STATUS}', p.payload#>>'{prev,STATUS}', p.payload#>>'{prev,status}') AS f,
              coalesce(p.payload#>>'{task,REAL_STATUS}', p.payload#>>'{task,STATUS}', p.payload#>>'{task,status}') AS t
         FROM sa.bitrix_task_payload_raw p
        WHERE p.task_id = ANY($1::bigint[]) AND p.received_at >= $2::timestamptz
          AND p.event = 'ONTASKUPDATE' AND (p.payload->'changed') ? 'STATUS'`, [taskIds, sinceIso]);
    for (const x of r.rows) {
      const id = Number(x.task_id);
      const list = out.get(id) ?? [];
      list.push({ at: new Date(x.at).toISOString(), from: Number(x.f), to: Number(x.t) });
      out.set(id, list);
    }
    return out;
  } catch (e) {
    console.warn('[logist-v2] события задач недоступны:', e instanceof Error ? e.message : e);
    return null;
  }
}

interface BxResultRow { id: number; taskId: number; createdBy?: number; createdAt?: string; text?: string }

// Кэш результатов по CHANGED_DATE задачи: новый результат меняет задачу — не изменилась, не перечитываем.
const resultsCache = new Map<number, { changed: string | null; list: LogistResult[] }>();

/** Результаты задач (tasks.task.result.list, v1 — проверено 04.12). Ошибки глотаются. */
export async function fetchResults(items: { id: number; changed: string | null }[]): Promise<Map<number, LogistResult[]>> {
  const out = new Map<number, LogistResult[]>();
  const need = items.filter(x => { const c = resultsCache.get(x.id); if (c && c.changed === x.changed) { out.set(x.id, c.list); return false; } return true; });
  if (!need.length) return out;
  const changed = new Map(need.map(x => [x.id, x.changed]));
  const cmds: Record<string, BatchCmd> = {};
  for (const { id } of need) cmds[`r${id}`] = { method: 'tasks.task.result.list', params: { taskId: id } };
  try {
    const r = await bxBatch<BxResultRow[]>(taskWebhook(), cmds);
    for (const [k, rows] of Object.entries(r.result)) {
      const id = Number(k.slice(1));
      const list = (Array.isArray(rows) ? rows : [])
        .map(x => ({ text: String(x.text ?? '').trim(), at: iso(x.createdAt), authorId: x.createdBy ? String(x.createdBy) : null }))
        .filter(x => x.text)
        .sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')));
      out.set(id, list);
      resultsCache.set(id, { changed: changed.get(id) ?? null, list });
    }
    if (resultsCache.size > 20_000) for (const k of [...resultsCache.keys()].slice(0, 5000)) resultsCache.delete(k);
  } catch (e) { console.warn('[logist-v2] результаты задач:', e instanceof Error ? e.message : e); }
  return out;
}

// Хвосты чатов (кто написал последним) — для «ждёт ответа менеджера». Сообщение в чате даёт событие Битрикса ~1 из 10,
// поэтому опрашиваем чаты открытых задач при пересборке; кэш по ACTIVITY_DATE — не изменилась активность, не перечитываем.
const tails = new Map<number, { activity: string | null; msgs: ChatTailMsg[] }>();

async function fetchTails(items: { chatId: number; activity: string | null }[]): Promise<Map<number, ChatTailMsg[]>> {
  const need = items.filter(x => { const c = tails.get(x.chatId); return !c || c.activity !== x.activity; });
  if (need.length) {
    const cmds: Record<string, BatchCmd> = {};
    for (const x of need) cmds[`c${x.chatId}`] = { method: 'im.dialog.messages.get', params: { DIALOG_ID: `chat${x.chatId}`, LIMIT: 10 } };
    try {
      const r = await bxBatch<{ messages?: { author_id: number; date: string }[] }>(taskWebhook(), cmds, 25);
      for (const x of need) {
        const p = r.result[`c${x.chatId}`];
        if (!p) continue;
        tails.set(x.chatId, { activity: x.activity, msgs: (p.messages ?? []).map(m => ({ authorId: String(m.author_id), system: Number(m.author_id) === 0, at: iso(m.date) ?? '' })) });
      }
    } catch (e) { console.warn('[logist-v2] хвосты чатов:', e instanceof Error ? e.message : e); }
  }
  const out = new Map<number, ChatTailMsg[]>();
  for (const x of items) { const c = tails.get(x.chatId); if (c) out.set(x.chatId, c.msgs); }
  if (tails.size > 3000) for (const k of [...tails.keys()].slice(0, 1000)) tails.delete(k);
  return out;
}

/** Сырые задачи → TaskCore (сделки, исходы, люди, циклы, результаты, хвосты чатов). */
export async function buildCores(raw: RawTask[], projects: Map<number, LogistProjectRef>): Promise<TaskCore[]> {
  for (const t of raw) { rememberName(t.creator?.id, t.creator?.name); rememberName(t.responsible?.id, t.responsible?.name); }
  const ids = raw.map(t => Number(t.id));
  const dealIds = raw.map(t => dealIdOf(t.ufCrmTask)).filter((x): x is number => !!x);
  const minCreated = raw.reduce((m, t) => Math.min(m, new Date(t.createdDate ?? Date.now()).getTime() || m), Date.now());
  const statuses = new Map(raw.map(t => [Number(t.id), normStatus(t.status, t.realStatus)]));
  const answered = ids.filter(id => { const s = statuses.get(id)!; return s === 4 || isClosed(s); });
  const open = raw.filter(t => !isClosed(statuses.get(Number(t.id))!) && Number(t.chatId));
  const changedOf = new Map(raw.map(t => [Number(t.id), t.changedDate ?? null]));
  const [deals, outcomes, moves, results, chatTails] = await Promise.all([
    fetchDeals(dealIds).catch(e => { console.warn('[logist-v2] сделки:', e instanceof Error ? e.message : e); return new Map<number, BigDealInfo>(); }),
    withTimeout(fetchOutcomes(dealIds), DB_TIMEOUT_MS, 'исходы сделок'),
    withTimeout(fetchStatusMoves(ids, new Date(minCreated - 86400_000).toISOString()), DB_TIMEOUT_MS, 'события задач'),
    fetchResults(answered.map(id => ({ id, changed: changedOf.get(id) ?? null }))),
    fetchTails(open.map(t => ({ chatId: Number(t.chatId), activity: t.activityDate ?? t.changedDate ?? null }))),
    loadNames(raw.flatMap(t => [t.responsibleId, t.createdBy]).filter(Boolean).map(String)),
  ]);
  const now = Date.now();
  return raw.map(t => {
    const id = Number(t.id);
    const groupId = Number(t.groupId) || 0;
    const status = statuses.get(id)!;
    const dealId = dealIdOf(t.ufCrmTask);
    const d = dealId ? deals.get(dealId) : undefined;
    const o = dealId ? outcomes?.get(dealId) : undefined;
    const resp = t.responsibleId && String(t.responsibleId) !== '0' ? String(t.responsibleId) : null;
    const creator = t.createdBy && String(t.createdBy) !== '0' ? String(t.createdBy) : null;
    const deadlineAt = iso(t.deadline);
    const res = results.get(id) ?? [];
    const p = projects.get(groupId);
    return {
      id, url: taskUrl(groupId, id),
      project: { id: groupId, name: p?.name ?? `Проект ${groupId}`, region: p?.region ?? null },
      title: parseTitle(t.title),
      deal: dealId ? {
        id: dealId, url: dealUrl(dealId), title: d?.title ?? null, amount: d ? d.amount : null, stageName: d?.stageName ?? null,
        outcome: o?.outcome ?? (d?.closed === 'won' ? 'sold' : d?.closed === 'lost' ? 'lost' : null), outcomeAt: o?.at ?? null,
      } : null,
      client: d?.title || null,
      // исполнитель = постановщик — задача ещё не взята логистом (поставлена из Монолитики «любому логисту очереди», 16.12)
      manager: personOf(creator), logist: resp && resp !== creator ? personOf(resp) : null,
      auditors: (t.auditors ?? []).map(String), accomplices: (t.accomplices ?? []).map(String),
      bxStatus: status, column: columnOf(status),
      taskControl: String(t.taskControl ?? '').toUpperCase() === 'Y',
      deadlineAt, overdue: !isClosed(status) && status !== 4 && !!deadlineAt && new Date(deadlineAt).getTime() < now,
      createdAt: iso(t.createdDate) ?? new Date(0).toISOString(), changedAt: iso(t.changedDate), closedAt: iso(t.closedDate),
      activityAt: iso(t.activityDate),
      cycles: cyclesOf(moves ? moves.get(id) ?? [] : null),
      waitingManager: waitingManagerOf(status, resp, creator, chatTails.get(Number(t.chatId)) ?? []),
      result: res.at(-1) ?? null,
      source: 'live' as const,
    } satisfies TaskCore;
  });
}

// ── снимок ──────────────────────────────────────────────────────────────────

export interface LiveSnapshot { at: number; groupIds: number[]; tasks: TaskCore[] }
let mem: LiveSnapshot | null = null;
let inflight: Promise<LiveSnapshot> | null = null;

async function rebuild(): Promise<LiveSnapshot> {
  if (inflight) return inflight;
  inflight = (async () => {
    const t0 = Date.now();
    const projects = await projectMap();
    const groupIds = [...projects.keys()];
    const tasks = groupIds.length ? await buildCores(await fetchLiveRaw(groupIds), projects) : [];
    mem = { at: Date.now(), groupIds, tasks };
    console.log(`[logist-v2] снимок: ${tasks.length} задач ${groupIds.length} проектов за ${Date.now() - t0} мс`);
    return mem;
  })().finally(() => { inflight = null; });
  return inflight;
}

/** Снимок открытых (+ свежезакрытых) задач. Старше FRESH_MS — отдаём и пересобираем в фоне. */
export async function loadLive(opts: { force?: boolean } = {}): Promise<LiveSnapshot & { stale: boolean }> {
  if (opts.force || !mem) return { ...(await rebuild()), stale: false };
  const stale = Date.now() - mem.at > FRESH_MS;
  if (stale) void rebuild().catch(e => console.warn('[logist-v2] фоновая пересборка:', e instanceof Error ? e.message : e));
  return { ...mem, stale };
}

/** Перечитать одну задачу и заменить её в снимке (после действия). null — задачи нет / не из проектов. */
export async function refreshLiveTask(taskId: number): Promise<TaskCore | null> {
  const [t, projects] = await Promise.all([fetchRawTask(taskId), projectMap()]);
  const keep = (mem?.tasks ?? []).filter(x => x.id !== taskId);
  if (!t || !projects.has(Number(t.groupId))) { if (mem) mem = { ...mem, tasks: keep }; return null; }
  const [core] = await buildCores([t], projects);
  if (mem) mem = { ...mem, tasks: core ? [...keep, core] : keep };
  return core ?? null;
}

/** Задача из снимка без похода в Битрикс (null — нет снимка или задачи в нём). */
export function liveTask(taskId: number): TaskCore | null {
  return mem?.tasks.find(x => x.id === taskId) ?? null;
}

// ── свежесть: события задач → снимок ────────────────────────────────────────
// Модуль событий (engine/events: вебхук Битрикса, payload_raw, опрос чатов) сообщает «задача изменилась» через
// onLogistTaskChanged. Изменённые задачи копим 1,5 с и перечитываем точечно (refreshLiveTask); пачка больше
// DIRTY_MAX (первая дозаливка, массовая сверка) — снимок помечается устаревшим, следующий запрос доски пересоберёт
// его в фоне. Своё действие (source 'action') снимок уже обновило — пропускаем. Без снимка в памяти — нечего сбрасывать.
// Подписка — на каждый экземпляр модуля (у каждого свой снимок mem); чужие не отписываем: если бандлер дал два
// экземпляра (роуты и instrumentation), отписка по общему ключу оставила бы один снимок без сброса. В dev после
// перезагрузки модуля старый слушатель остаётся, но его снимок никто не читает.
const DIRTY_MAX = 15;
const dirty = new Set<number>();
let dirtyTimer: ReturnType<typeof setTimeout> | null = null;

async function flushDirty(): Promise<void> {
  dirtyTimer = null;
  const ids = [...dirty];
  dirty.clear();
  if (!mem || !ids.length) return;
  if (ids.length > DIRTY_MAX) { mem = { ...mem, at: 0 }; return; }
  for (const id of ids) {
    await refreshLiveTask(id).catch(e => {
      console.warn(`[logist-v2] перечитать задачу ${id} после события:`, e instanceof Error ? e.message : e);
      if (mem) mem = { ...mem, at: 0 };
    });
  }
}

export function invalidateBoardSnapshot(c: Pick<LogistTaskChange, 'taskId' | 'source'>): void {
  if (c.source === 'action' || !mem) return;
  if (!Number.isInteger(c.taskId) || c.taskId <= 0) return;
  dirty.add(c.taskId);
  dirtyTimer ??= setTimeout(() => { void flushDirty(); }, 1500);
}

onLogistTaskChanged(invalidateBoardSnapshot);


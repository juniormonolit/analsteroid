// БД модуля событий: журнал logist_task_events, чат logist_task_chat, курсоры (миграция 312).
// Пишет только свои таблицы. Запись перехода — под транзакционной advisory-блокировкой по задаче: вебхук,
// payload_raw и опрос могут прийти одновременно, «было» и проверка дублей должны видеть друг друга.
import type { PoolClient } from 'pg';
import { analyticsDb, systemDb } from '@/lib/db/clients';
import type { ChatSummary, JournalRow, JournalSource, KnownState, TaskSnapshot } from './contract';
import { diffSnapshot, isDuplicate } from './snapshot';

const LOCK_NS = 7312;

interface DbRow {
  task_id: string; group_id: number | null; at: Date; status_from: number | null; status_to: number | null;
  responsible_from: string | null; responsible_to: string | null; changed_by: string | null;
  source: JournalSource; source_ref: string | null; event: string | null;
}
const num = (v: string | null) => (v === null ? null : Number(v));
const toRow = (r: DbRow): JournalRow => ({
  taskId: Number(r.task_id), groupId: r.group_id, at: new Date(r.at).toISOString(),
  statusFrom: r.status_from, statusTo: r.status_to, responsibleFrom: num(r.responsible_from), responsibleTo: num(r.responsible_to),
  changedBy: num(r.changed_by), source: r.source, sourceRef: num(r.source_ref), event: r.event,
});
const COLS = 'task_id::text, group_id, at, status_from, status_to, responsible_from::text, responsible_to::text, changed_by::text, source, source_ref::text, event';

const isMissingTable = (e: unknown) => (e as { code?: string })?.code === '42P01';

// ── проекты логистов ──────────────────────────────────────────────────────────────────────
const g = globalThis as unknown as { __logistEventGroups?: { at: number; ids: Set<number> } };
const GROUPS_TTL_MS = 5 * 60_000;

/** group_id 29 проектов снабжения (logist_queues, активные). Кэш 5 мин; таблицы нет — пусто. */
export async function logistGroupIds(): Promise<Set<number>> {
  const c = g.__logistEventGroups;
  if (c && Date.now() - c.at < GROUPS_TTL_MS) return c.ids;
  try {
    const r = await systemDb().query<{ group_id: number }>('SELECT group_id FROM logist_queues WHERE active');
    const ids = new Set(r.rows.map(x => Number(x.group_id)));
    g.__logistEventGroups = { at: Date.now(), ids };
    return ids;
  } catch (e) {
    console.warn('[logist-events] logist_queues не прочитались:', e instanceof Error ? e.message : e);
    return c?.ids ?? new Set();
  }
}

/** Проект задачи по копии Битрикса (лаг ≤5 мин; новой задачи там может не быть — undefined). */
export async function groupFromCopy(taskId: number): Promise<number | null | undefined> {
  const r = await analyticsDb().query<{ group_id: number | null }>(
    'SELECT group_id FROM sa.bitrix_task_current WHERE task_id = $1', [taskId],
  ).catch(() => ({ rows: [] as { group_id: number | null }[] }));
  return r.rows.length ? r.rows[0]!.group_id : undefined;
}

/** Есть ли задача в нашем журнале (значит, она из проектов логистов). */
export async function isKnownTask(taskId: number): Promise<boolean> {
  const r = await systemDb().query('SELECT 1 FROM logist_task_events WHERE task_id = $1 LIMIT 1', [taskId]);
  return r.rows.length > 0;
}

// ── журнал ────────────────────────────────────────────────────────────────────────────────
type Q = Pick<PoolClient, 'query'>;

async function knownAt(db: Q, taskId: number, at?: string): Promise<KnownState | null> {
  const r = await db.query<DbRow>(
    `SELECT ${COLS} FROM logist_task_events WHERE task_id = $1 ${at ? 'AND at <= $2' : ''} ORDER BY at DESC, id DESC LIMIT 1`,
    at ? [taskId, at] : [taskId],
  );
  const x = r.rows[0];
  return x ? { status: x.status_to, responsibleId: num(x.responsible_to), at: new Date(x.at).toISOString() } : null;
}

async function neighbours(db: Q, taskId: number, at: string): Promise<JournalRow[]> {
  const r = await db.query<DbRow>(
    `SELECT ${COLS} FROM logist_task_events
      WHERE task_id = $1 AND at BETWEEN $2::timestamptz - interval '15 minutes' AND $2::timestamptz + interval '15 minutes'`,
    [taskId, at],
  );
  return r.rows.map(toRow);
}

async function insert(db: Q, row: JournalRow): Promise<boolean> {
  const r = await db.query<{ id: string }>(
    `INSERT INTO logist_task_events (task_id, group_id, at, status_from, status_to, responsible_from, responsible_to,
       changed_by, source, source_ref, event)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (source, source_ref) WHERE source_ref IS NOT NULL DO NOTHING
     RETURNING id::text`,
    [row.taskId, row.groupId, row.at, row.statusFrom, row.statusTo, row.responsibleFrom, row.responsibleTo,
      row.changedBy, row.source, row.sourceRef ?? null, row.event ?? null],
  );
  return r.rows.length > 0;
}

/**
 * Записать наблюдение задачи. known:
 *  • не передан — «было» = последнее состояние журнала (вебхук, опрос, наше действие);
 *  • 'asOf' — состояние журнала на момент наблюдения (история payload_raw без prev);
 *  • объект — «было» известно точно (prev из payload_raw); null — задача только что создана.
 * Возвращает записанную строку или null (ничего не поменялось / дубль).
 */
export async function recordSnapshot(
  snap: TaskSnapshot, source: JournalSource,
  o: { event?: string | null; sourceRef?: number | null; fallbackAt?: string; known?: KnownState | null | 'asOf' } = {},
): Promise<JournalRow | null> {
  const client = await systemDb().connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1, $2)', [LOCK_NS, snap.taskId % 2_147_483_647]);
    const fallbackAt = o.fallbackAt ?? new Date().toISOString();
    let known: KnownState | null;
    if (o.known === undefined) known = await knownAt(client, snap.taskId);
    else if (o.known === 'asOf') known = await knownAt(client, snap.taskId, snap.statusChangedAt ?? snap.changedAt ?? fallbackAt);
    else if (o.known === null) {
      // «создана» — но если журнал уже знает задачу (вебхук успел раньше), сравниваем с ним
      known = await knownAt(client, snap.taskId);
    } else known = o.known;
    const row = diffSnapshot(known, snap, source, { event: o.event, sourceRef: o.sourceRef, fallbackAt });
    let written = false;
    if (row && !isDuplicate(row, await neighbours(client, snap.taskId, row.at))) written = await insert(client, row);
    await client.query('COMMIT');
    return written ? row : null;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Журнал задач (для циклов/SLA движка и аналитики), по возрастанию времени. */
export async function loadJournal(taskIds: readonly number[]): Promise<Map<number, JournalRow[]>> {
  const out = new Map<number, JournalRow[]>();
  const ids = [...new Set(taskIds.filter(n => Number.isInteger(n) && n > 0))];
  if (!ids.length) return out;
  try {
    const r = await systemDb().query<DbRow>(
      `SELECT ${COLS} FROM logist_task_events WHERE task_id = ANY($1::bigint[]) ORDER BY task_id, at, id`, [ids],
    );
    for (const x of r.rows.map(toRow)) {
      const l = out.get(x.taskId) ?? [];
      l.push(x);
      out.set(x.taskId, l);
    }
  } catch (e) {
    if (!isMissingTable(e)) throw e;
  }
  return out;
}

/** Задачи, открытые по журналу (последний «стал» не 5/7), за последние days дней — для сверки опросом. */
export async function openTasksByJournal(groupIds: readonly number[], days = 90): Promise<{ taskId: number; status: number | null }[]> {
  if (!groupIds.length) return [];
  const r = await systemDb().query<{ task_id: string; status_to: number | null }>(
    `SELECT task_id::text, status_to FROM (
       SELECT DISTINCT ON (task_id) task_id, status_to FROM logist_task_events
        WHERE group_id = ANY($1::int[]) AND at > now() - make_interval(days => $2)
        ORDER BY task_id, at DESC, id DESC) x
      WHERE status_to IS NULL OR status_to NOT IN (5, 7)`, [groupIds, days],
  );
  return r.rows.map(x => ({ taskId: Number(x.task_id), status: x.status_to }));
}

// ── чат ───────────────────────────────────────────────────────────────────────────────────
export interface ChatRow {
  taskId: number; groupId: number | null; chatId: number | null; chatResolved: boolean;
  checkedAt: string | null; statusCheckedAt: string | null; summary: ChatSummary;
}
interface ChatDb {
  task_id: string; group_id: number | null; chat_id: string | null; chat_resolved: boolean; last_message_at: Date | null;
  last_author_id: string | null; last_author_role: ChatSummary['lastAuthorRole']; last_manager_at: Date | null;
  last_logist_at: Date | null; manager_answered: boolean; logist_answered: boolean; checked_at: Date | null; status_checked_at: Date | null;
}
const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

export async function loadChats(taskIds: readonly number[]): Promise<Map<number, ChatRow>> {
  const out = new Map<number, ChatRow>();
  if (!taskIds.length) return out;
  try {
    const r = await systemDb().query<ChatDb>('SELECT * FROM logist_task_chat WHERE task_id = ANY($1::bigint[])', [[...taskIds]]);
    for (const x of r.rows) {
      out.set(Number(x.task_id), {
        taskId: Number(x.task_id), groupId: x.group_id, chatId: num(x.chat_id), chatResolved: x.chat_resolved,
        checkedAt: iso(x.checked_at), statusCheckedAt: iso(x.status_checked_at),
        summary: {
          lastMessageAt: iso(x.last_message_at), lastAuthorId: num(x.last_author_id), lastAuthorRole: x.last_author_role,
          lastManagerAt: iso(x.last_manager_at), lastLogistAt: iso(x.last_logist_at),
          managerAnswered: x.manager_answered, logistAnswered: x.logist_answered,
        },
      });
    }
  } catch (e) {
    if (!isMissingTable(e)) throw e;
  }
  return out;
}

/** Отметить, что статус задачи сверен опросом, и запомнить chat_id (если Битрикс его отдал). */
export async function touchTaskChat(taskId: number, groupId: number | null, chatId: number | null, statusChecked: boolean): Promise<void> {
  await systemDb().query(
    `INSERT INTO logist_task_chat (task_id, group_id, chat_id, chat_resolved, status_checked_at)
     VALUES ($1, $2, $3::bigint, $3::bigint IS NOT NULL, CASE WHEN $4::boolean THEN now() END)
     ON CONFLICT (task_id) DO UPDATE SET group_id = coalesce(EXCLUDED.group_id, logist_task_chat.group_id),
       chat_id = coalesce(EXCLUDED.chat_id, logist_task_chat.chat_id),
       chat_resolved = logist_task_chat.chat_resolved OR EXCLUDED.chat_resolved,
       status_checked_at = coalesce(EXCLUDED.status_checked_at, logist_task_chat.status_checked_at), updated_at = now()`,
    [taskId, groupId, chatId, statusChecked],
  );
}

/** Записать итог чтения чата. Возвращает true, если последнее сообщение поменялось. */
export async function saveChatSummary(taskId: number, groupId: number | null, chatId: number | null, s: ChatSummary): Promise<boolean> {
  const r = await systemDb().query<{ changed: boolean }>(
    `WITH prev AS (SELECT last_message_at, last_author_id FROM logist_task_chat WHERE task_id = $1)
     INSERT INTO logist_task_chat (task_id, group_id, chat_id, chat_resolved, last_message_at, last_author_id, last_author_role,
       last_manager_at, last_logist_at, manager_answered, logist_answered, checked_at, updated_at)
     VALUES ($1, $2, $3, true, $4, $5, $6, $7, $8, $9, $10, now(), now())
     ON CONFLICT (task_id) DO UPDATE SET group_id = coalesce(EXCLUDED.group_id, logist_task_chat.group_id),
       chat_id = coalesce(EXCLUDED.chat_id, logist_task_chat.chat_id), chat_resolved = true,
       last_message_at = EXCLUDED.last_message_at, last_author_id = EXCLUDED.last_author_id,
       last_author_role = EXCLUDED.last_author_role, last_manager_at = EXCLUDED.last_manager_at,
       last_logist_at = EXCLUDED.last_logist_at, manager_answered = EXCLUDED.manager_answered,
       logist_answered = EXCLUDED.logist_answered, checked_at = now(), updated_at = now()
     RETURNING (SELECT last_message_at FROM prev) IS DISTINCT FROM $4::timestamptz
            OR (SELECT last_author_id FROM prev) IS DISTINCT FROM $5::bigint AS changed`,
    [taskId, groupId, chatId, s.lastMessageAt, s.lastAuthorId, s.lastAuthorRole, s.lastManagerAt, s.lastLogistAt,
      s.managerAnswered, s.logistAnswered],
  );
  return r.rows[0]?.changed ?? false;
}

// ── курсоры ───────────────────────────────────────────────────────────────────────────────
export async function getCursor(name: string): Promise<number> {
  const r = await systemDb().query<{ last_id: string }>('SELECT last_id::text FROM logist_task_event_cursor WHERE name = $1', [name]);
  return r.rows[0] ? Number(r.rows[0].last_id) : 0;
}
export async function setCursor(name: string, lastId: number): Promise<void> {
  await systemDb().query(
    `INSERT INTO logist_task_event_cursor (name, last_id, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (name) DO UPDATE SET last_id = EXCLUDED.last_id, updated_at = now()`, [name, lastId],
  );
}

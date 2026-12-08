// Задачник на общем канбане (ТЗ 08.12 «единый канбан», этап 2): то, что у больших чеков есть на карточке, — и у
// задач Задачника. Всё — дополнение к списку задач (GET /api/tasker/tasks), сбой любой части доску не роняет.
//  • «новое / просмотрено» (tasker_task_seen, миграция 323) — по образцу big-deals engine/fresh.ts: новое для смотрящего —
//    то, что случилось после его прошлого открытия задачи и не им самим: task — новая задача (поставил не он),
//    control — сдана на проверку, returned — вернули на доработку. Нет записи по задаче — точка отсчёта пользователя
//    (task_id = 0, ставится при первом запросе — иначе при первом входе загорелась бы вся доска).
//  • заметка к карточке (tasker_task_notes) — как big_task_notes: одна на задачу, видна всем, кто видит задачу.
//  • сделка «сейчас» у задач по сделке — сумма, стадия, «дело на» (определение общее с отчётами, lib/reports/nextActivity.ts).
// До наката 323 (таблиц нет) — без «нового» и заметок, молча.
import { analyticsDb, systemDb } from '@/lib/db/clients';
import { nextActivityAtSql, nextActivityKindSql } from '@/lib/reports/nextActivity';
import { ACTIVITY_TYPE_LABELS } from '@/app/api/reports/deal/activities/route';
import type { TaskerCardNote, TaskerDealLive, TaskerFresh, TaskerFreshKind, TaskerTask } from '../types';

export const NOTE_MAX = 2000;
const ORDER: TaskerFreshKind[] = ['control', 'returned', 'task'];
const missingTable = (e: unknown) => (e as { code?: string })?.code === '42P01';
const warn = (what: string, e: unknown) => { if (!missingTable(e)) console.warn(`[tasker board] ${what}:`, e instanceof Error ? e.message : e); };

/** Карточки с «новым». userKey — id пользователя Монолитики, viewerBx — его Bitrix id. */
async function withFresh(tasks: TaskerTask[], userKey: string, viewerBx: string | null): Promise<void> {
  const db = systemDb();
  const r = await db.query<{ task_id: string; seen_at: Date }>('SELECT task_id::text, seen_at FROM tasker_task_seen WHERE user_id = $1', [userKey]);
  const seen = new Map(r.rows.map(x => [Number(x.task_id), new Date(x.seen_at).toISOString()]));
  const base = seen.get(0);
  if (!base) {
    await db.query('INSERT INTO tasker_task_seen (user_id, task_id, seen_at) VALUES ($1, 0, now()) ON CONFLICT DO NOTHING', [userKey]);
    return; // первый вход — точка отсчёта, нового нет
  }
  for (const t of tasks) {
    const since = seen.get(t.id) ?? base;
    const kinds = new Set<TaskerFreshKind>();
    if (t.status === 'review' && t.doneAt && t.doneAt > since) kinds.add('control');
    if (t.returnedAt && t.returnedAt > since) kinds.add('returned');
    if (t.createdAt > since && String(t.creator.id) !== viewerBx && !seen.has(t.id)) kinds.add('task');
    if (kinds.size) t.fresh = { kinds: ORDER.filter(k => kinds.has(k)), since } satisfies TaskerFresh;
  }
}

/** Отметить задачу просмотренной; вернуть прошлую отметку (для разделителя «новое» в ленте). */
export async function markTaskSeen(userKey: string, taskId: number): Promise<string | null> {
  const r = await systemDb().query<{ seen_at: Date | null }>(
    `WITH prev AS (SELECT seen_at FROM tasker_task_seen WHERE user_id = $1 AND task_id = $2),
          base AS (SELECT seen_at FROM tasker_task_seen WHERE user_id = $1 AND task_id = 0),
          up AS (INSERT INTO tasker_task_seen (user_id, task_id, seen_at) VALUES ($1, $2, now())
                 ON CONFLICT (user_id, task_id) DO UPDATE SET seen_at = now())
     SELECT coalesce((SELECT seen_at FROM prev), (SELECT seen_at FROM base)) AS seen_at`,
    [userKey, taskId],
  );
  const v = r.rows[0]?.seen_at;
  return v ? new Date(v).toISOString() : null;
}

async function withNotes(tasks: TaskerTask[]): Promise<void> {
  if (!tasks.length) return;
  const r = await systemDb().query<{ task_id: string; text: string; author_name: string | null; updated_at: Date }>(
    'SELECT task_id::text, text, author_name, updated_at FROM tasker_task_notes WHERE task_id = ANY($1::bigint[])', [tasks.map(t => t.id)],
  );
  const map = new Map(r.rows.map(x => [Number(x.task_id), { text: x.text, author: x.author_name, at: new Date(x.updated_at).toISOString() }]));
  for (const t of tasks) t.note = map.get(t.id) ?? null;
}

/** Сохранить заметку (пустой текст — удалить). */
export async function saveTaskNote(taskId: number, text: string, author: { id: string | null; name: string | null }): Promise<TaskerCardNote | null> {
  const t = text.replace(/\r\n/g, '\n').trim().slice(0, NOTE_MAX);
  const db = systemDb();
  if (!t) { await db.query('DELETE FROM tasker_task_notes WHERE task_id = $1', [taskId]); return null; }
  const r = await db.query<{ updated_at: Date }>(
    `INSERT INTO tasker_task_notes (task_id, text, author_id, author_name, updated_at) VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (task_id) DO UPDATE SET text = EXCLUDED.text, author_id = EXCLUDED.author_id, author_name = EXCLUDED.author_name, updated_at = now()
     RETURNING updated_at`,
    [taskId, t, author.id, author.name],
  );
  return { text: t, author: author.name, at: new Date(r.rows[0].updated_at).toISOString() };
}

/** Сделки «сейчас» одним запросом (таймаут 8 с, как «Дело на» больших). null — БД недоступна. */
export async function loadDealsLive(dealIds: number[]): Promise<Map<number, TaskerDealLive> | null> {
  const out = new Map<number, TaskerDealLive>();
  if (!dealIds.length) return out;
  try {
    const q = analyticsDb().query<{
      deal_id: string; amount: string | null; stage: string | null; stage_type: string | null; sold_at: Date | null; lost_at: Date | null;
      contact_id: string | null; company_id: string | null; at: Date | null; kind: { type: string | null; name: string | null } | null;
    }>(
      `SELECT d.deal_id::text AS deal_id, d.amount, s.name AS stage, s.stage_type, d.sold_at, d.lost_at,
              d.contact_id::text AS contact_id, d.company_id::text AS company_id,
              ${nextActivityAtSql('d', 's')} AS at, ${nextActivityKindSql('d', 's')} AS kind
         FROM sa.deals d LEFT JOIN sa.stages s ON s.id = d.stage_id
        WHERE d.deal_id = ANY($1::bigint[])`,
      [dealIds],
    );
    q.catch(() => {});
    const res = await Promise.race([q, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout 8s')), 8000))]);
    for (const x of res.rows) {
      const type = x.at ? x.kind?.type ?? null : null;
      const closed = x.stage_type === 'WON' || x.sold_at ? 'won' : x.stage_type === 'LOSS' || x.lost_at ? 'lost' : null;
      out.set(Number(x.deal_id), {
        amount: x.amount === null ? null : Number(x.amount),
        stage: x.stage,
        closed,
        nextActivity: closed ? null : { at: x.at ? new Date(x.at).toISOString() : null, type: type ? ACTIVITY_TYPE_LABELS[type] ?? type : null, name: x.at ? x.kind?.name ?? null : null },
        contactId: Number(x.contact_id) || null,
        companyId: Number(x.company_id) || null,
      });
    }
    return out;
  } catch (e) {
    console.warn('[tasker board] сделки «сейчас» (sa.deals) недоступны:', e instanceof Error ? e.message : e);
    return null;
  }
}

/** Дополнить список задач (на месте): «новое», заметки, сделки «сейчас». Части независимы и падают молча. */
export async function withBoardExtras(tasks: TaskerTask[], userKey: string, viewerBx: string | null): Promise<TaskerTask[]> {
  const dealIds = [...new Set(tasks.filter(t => t.kind === 'deal' && t.dealId).map(t => t.dealId!))];
  await Promise.all([
    withFresh(tasks, userKey, viewerBx).catch(e => warn('«новое»', e)),
    withNotes(tasks).catch(e => warn('заметки', e)),
    loadDealsLive(dealIds).then(m => { if (m) for (const t of tasks) if (t.kind === 'deal' && t.dealId) t.dealLive = m.get(t.dealId) ?? null; }),
  ]);
  return tasks;
}

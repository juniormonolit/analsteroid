// Хранилище «Недавних» и «Избранного» (migrations/329_kanban_task_marks.sql). Только свои записи: user_id — из сессии,
// с клиента не принимается. Нет таблицы (329 не накатана) — 42P01: роут отдаёт пустые списки, запись молча пропускает.
import { systemDb } from '@/lib/db/clients';
import { FAVORITES_MAX, RECENT_KEEP, splitMarks, type MarksBoard, type MarksPost, type MarksResponse, type TaskMark } from './core';

const iso = (v: Date | string | null) => (v ? new Date(v).toISOString() : null);

export async function listMarks(userId: string, board: MarksBoard): Promise<MarksResponse> {
  const r = await systemDb().query<{ task_id: string; title: string | null; opened_at: Date | null; favorite_at: Date | null }>(
    `SELECT task_id, title, opened_at, favorite_at FROM kanban_task_marks
      WHERE user_id = $1 AND board = $2 ORDER BY opened_at DESC NULLS LAST LIMIT $3`,
    [userId, board, RECENT_KEEP + FAVORITES_MAX]);
  const rows: TaskMark[] = r.rows.map(x => ({ taskId: Number(x.task_id), title: x.title, openedAt: iso(x.opened_at), favoriteAt: iso(x.favorite_at) }));
  return splitMarks(rows);
}

export async function applyMarkDb(userId: string, p: MarksPost): Promise<void> {
  const db = systemDb();
  if (p.op === 'open') {
    await db.query(
      `INSERT INTO kanban_task_marks (user_id, board, task_id, title, opened_at) VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (user_id, board, task_id) DO UPDATE SET opened_at = now(), title = COALESCE(EXCLUDED.title, kanban_task_marks.title)`,
      [userId, p.board, p.taskId, p.title]);
    // История — не больше RECENT_KEEP на доску: старше — удалить (избранное остаётся, у него только гасим opened_at).
    await db.query(
      `WITH keep AS (SELECT task_id FROM kanban_task_marks WHERE user_id = $1 AND board = $2 AND opened_at IS NOT NULL
                      ORDER BY opened_at DESC LIMIT $3),
            gone AS (DELETE FROM kanban_task_marks m WHERE m.user_id = $1 AND m.board = $2 AND m.favorite_at IS NULL
                      AND m.task_id NOT IN (SELECT task_id FROM keep) RETURNING 1)
       UPDATE kanban_task_marks m SET opened_at = NULL WHERE m.user_id = $1 AND m.board = $2 AND m.opened_at IS NOT NULL
          AND m.favorite_at IS NOT NULL AND m.task_id NOT IN (SELECT task_id FROM keep)`,
      [userId, p.board, RECENT_KEEP]);
    return;
  }
  if (p.op === 'fav') {
    const n = await db.query<{ n: string }>(`SELECT count(*) AS n FROM kanban_task_marks WHERE user_id = $1 AND board = $2 AND favorite_at IS NOT NULL`, [userId, p.board]);
    if (Number(n.rows[0]?.n ?? 0) >= FAVORITES_MAX) throw new Error(`В избранном уже ${FAVORITES_MAX} задач — уберите лишние`);
    await db.query(
      `INSERT INTO kanban_task_marks (user_id, board, task_id, title, favorite_at) VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (user_id, board, task_id) DO UPDATE SET favorite_at = COALESCE(kanban_task_marks.favorite_at, now()),
         title = COALESCE(EXCLUDED.title, kanban_task_marks.title)`,
      [userId, p.board, p.taskId, p.title]);
    return;
  }
  await db.query(`UPDATE kanban_task_marks SET favorite_at = NULL WHERE user_id = $1 AND board = $2 AND task_id = $3`, [userId, p.board, p.taskId]);
  await db.query(`DELETE FROM kanban_task_marks WHERE user_id = $1 AND board = $2 AND task_id = $3 AND opened_at IS NULL AND favorite_at IS NULL`, [userId, p.board, p.taskId]);
}

// Журнал «до»: прежние товары сделки перед crm.deal.productrows.set формы «Ответить на запрос» (миграция 332).
// Правка владельца 17.12 (задача 188861: 6 строк сделки заменены похожими номенклатурами, прежние не сохранились).
// Порядок: таблица logist_answer_rows_backup → не вышло (нет таблицы/БД) — Redis на 180 дней → не вышло и там —
// ошибка, товары сделки НЕ пишем. Строка в app.log — всегда, с JSON прежних строк (в них товары и цены, без ПДн).
import { systemDb } from '@/lib/db/clients';
import { redisReady } from '@/lib/cache/redis';
import type { BxProductRow, BxRowInput } from '../bitrix/format';

export interface DealRowsBackup {
  taskId: number;
  dealId: number;
  author: { id: string | null; name: string };
  before: BxProductRow[];
  after: BxRowInput[];
}

const REDIS_TTL_SEC = 180 * 24 * 3600;

/** Сохранить «до». Возвращает ссылку на запись (`db:123` / `redis:<key>`); не сохранилось нигде — бросает. */
export async function backupDealRows(b: DealRowsBackup): Promise<string> {
  const before = JSON.stringify(b.before), after = JSON.stringify(b.after);
  let ref: string | null = null, dbErr = '';
  try {
    const r = await systemDb().query<{ id: string }>(
      `INSERT INTO logist_answer_rows_backup (task_id, deal_id, author_id, author_name, rows_before, rows_after)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb) RETURNING id`,
      [b.taskId, b.dealId, b.author.id, b.author.name, before, after]);
    ref = `db:${r.rows[0].id}`;
  } catch (e) {
    dbErr = e instanceof Error ? e.message : String(e);
    const redis = await redisReady().catch(() => null);
    if (redis) {
      const key = `logist:answer:rows-before:${b.dealId}:${Date.now()}`;
      const ok = await redis.set(key, JSON.stringify({ taskId: b.taskId, dealId: b.dealId, author: b.author, before: b.before, after: b.after, at: new Date().toISOString() }), 'EX', REDIS_TTL_SEC).catch(() => null);
      if (ok === 'OK') ref = `redis:${key}`;
    }
  }
  console.log(`[logist-answer] товары сделки ${b.dealId} до ответа (задача ${b.taskId}, ${b.author.name}) → ${ref ?? 'НЕ СОХРАНЕНО'}${dbErr ? ` (БД: ${dbErr.slice(0, 200)})` : ''}: ${before}`);
  if (!ref) throw new Error('не сохранились прежние товары сделки (журнал «до») — запись не делали, чтобы её можно было откатить');
  return ref;
}

// Увольнятор, логистика (v6, 19.12): записи Монолитики, не Битрикса.
//  • logist_request  — запрос «в работе» у уволенного → другому логисту (то же, что действие «reassign» канбана запросов:
//    держатель, version+1, событие reassigned в журнале запроса от имени «Увольнятор»);
//  • logist_queue    — членство в очереди → удалить (роль lead вместе с ним).
// Дубль-задачу запроса в Битриксе не трогаем (запись в Битрикс — отдельным решением): исполнитель в ней сменится при
// ближайшем действии логиста по запросу, как и при обычной передаче вне синка.
import { systemDb } from '@/lib/db/clients';
import { DismissalItemError, type ExecItem, type ExecResult } from './execute';
import { userNameMap } from './users';

const done = (detail: string): ExecResult => ({ status: 'done', detail });
const skipped = (detail: string): ExecResult => ({ status: 'skipped', detail });

export async function execLogist(it: ExecItem, sourceId: number): Promise<ExecResult> {
  const db = systemDb();
  if (it.kind === 'logist_queue') {
    if (it.action !== 'remove') throw new DismissalItemError(`Для членства в очереди действие ${it.action} недопустимо`);
    const r = await db.query(`DELETE FROM logist_queue_members WHERE queue_id = $1 AND user_bitrix_id = $2`, [it.entityId, String(sourceId)]);
    return (r.rowCount ?? 0) > 0 ? done('Убран из очереди') : skipped('Уже не в этой очереди');
  }
  // logist_request
  if (it.action !== 'transfer' || !it.target) throw new DismissalItemError('Для запроса логисту нужен получатель');
  const name = (await userNameMap([it.target]))[it.target] ?? `#${it.target}`;
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const cur = await client.query<{ logist_bitrix_id: string | null; status: string; cycle: number; queue_id: number | null }>(
      `SELECT logist_bitrix_id, status, cycle, queue_id FROM logist_requests WHERE id = $1 FOR UPDATE`, [it.entityId]);
    const row = cur.rows[0];
    if (!row) { await client.query('ROLLBACK'); return skipped('Запрос не найден'); }
    if (row.logist_bitrix_id === String(it.target)) { await client.query('ROLLBACK'); return done('Запрос уже у получателя'); }
    if (row.logist_bitrix_id !== String(sourceId) || row.status !== 'in_work') {
      await client.query('ROLLBACK');
      return skipped(`Запрос уже не в работе у него (статус «${row.status}»${row.logist_bitrix_id ? `, держатель #${row.logist_bitrix_id}` : ''}) — не трогали`);
    }
    await client.query(
      `UPDATE logist_requests SET logist_bitrix_id = $2, logist_name = $3, version = version + 1, last_event_at = now(), updated_at = now() WHERE id = $1`,
      [it.entityId, String(it.target), name]);
    await client.query(
      `INSERT INTO logist_request_events (request_id, kind, cycle, from_status, to_status, queue_id, actor_bitrix_id, actor_login, actor_name, data)
       VALUES ($1, 'reassigned', $2, 'in_work', 'in_work', $3, NULL, NULL, 'Увольнятор', $4)`,
      [it.entityId, row.cycle, row.queue_id, JSON.stringify({ from: { bitrixId: String(sourceId) }, to: { bitrixId: String(it.target), name }, comment: 'Увольнение сотрудника — запросы переданы' })]);
    await client.query('COMMIT');
    return done(`Передан логисту ${name}`);
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

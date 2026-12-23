// Кто ведёт сделку СЕЙЧАС (жалоба РОПа 23.12: «у Степаньян менеджер сверху всё ещё Смирнов»). У проданной сделки менеджер в
// sa.deals заморожен — это продавец (миграция 266), и карточка держится за ним, хотя в Битриксе сделку уже передали.
// Попытки передачи триггер пишет в sa.deal_seller_freeze_log: последняя — действующий менеджер. Хозяин карточки (чей
// заказчик, права, счётчики, отчёты) не меняется: это только подпись, получатель задачи по умолчанию и доска «Ничьих».
import { analyticsDb } from '@/lib/db/clients';

/** Сделка → bitrix id действующего менеджера; только те, где он отличается от замороженного. */
export async function fetchCurrentManagers(dealIds: number[]): Promise<Map<number, string>> {
  if (!dealIds.length) return new Map();
  const r = await analyticsDb().query<{ deal_id: string; cur: string }>(
    `SELECT deal_id::text, cur FROM (
       SELECT DISTINCT ON (l.deal_id) l.deal_id, l.bitrix_manager_id::text AS cur, d.current_manager_id::text AS sa
         FROM sa.deal_seller_freeze_log l JOIN sa.deals d ON d.deal_id = l.deal_id
        WHERE l.deal_id = ANY($1::bigint[]) AND l.bitrix_manager_id > 0
        ORDER BY l.deal_id, l.last_at DESC) x
      WHERE x.cur IS DISTINCT FROM x.sa`, [dealIds]);
  return new Map(r.rows.map(x => [Number(x.deal_id), x.cur]));
}

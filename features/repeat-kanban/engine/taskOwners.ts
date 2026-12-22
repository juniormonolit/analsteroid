// Карточка видна и по ИСПОЛНИТЕЛЮ задачи (жалоба РОПов 22.12: «задачи, переведённые с уволенных на работающих, не видно,
// если делать сортировку по отделам»). Заказчик на доске принадлежит менеджеру последней сделки, а у проданных сделок
// менеджер в sa.deals заморожен (продавец, миграция 266) — задачу и сделку в Битриксе передали, а карточка осталась за
// прежним: фильтр отдела / менеджера и зона РОПа её теряли, принять сданную задачу было негде (сделка 134519; на 22.12 —
// 39 открытых задач). Теперь к заказчикам менеджеров доски добавляются заказчики с открытой задачей проекта «Повторные
// продажи» (вкл. «ждёт приёмки»), исполнитель которой — на доске. Менеджер на карточке остаётся настоящий.
import { analyticsDb } from '@/lib/db/clients';
import { REPEAT_PROJECT_GROUP_ID } from './config';
import { fetchOrphanDealClients, type DealClient } from './dealFixes';
import { clientKeyOfDeal } from './taskOwnersShared';

/** Ключи заказчиков, по сделкам которых у этих людей есть открытая задача повторки. */
export async function fetchTaskClientKeys(responsibleIds: string[]): Promise<Set<string>> {
  if (!responsibleIds.length) return new Set();
  const [r, fix] = await Promise.all([
    analyticsDb().query<{ deal_id: string; funnel_id: number | null; contact_id: string | null; company_id: string | null }>(
      `SELECT DISTINCT d.deal_id::text AS deal_id, d.funnel_id, d.contact_id::text AS contact_id, d.company_id::text AS company_id
         FROM sa.bitrix_task_current t JOIN sa.deals d ON d.deal_id = t.deal_id
        WHERE t.group_id = $2 AND NOT t.is_deleted AND t.status IN (1, 2, 3, 4) AND t.responsible_id::text = ANY($1::text[])`,
      [responsibleIds, REPEAT_PROJECT_GROUP_ID]),
    fetchOrphanDealClients().catch(() => new Map<number, DealClient>()),
  ]);
  const out = new Set<string>();
  for (const x of r.rows) {
    const dealId = Number(x.deal_id);
    const k = clientKeyOfDeal({ dealId, funnelId: x.funnel_id === null ? null : Number(x.funnel_id), contactId: Number(x.contact_id) || null, companyId: Number(x.company_id) || null }, fix.get(dealId));
    if (k) out.add(k);
  }
  return out;
}

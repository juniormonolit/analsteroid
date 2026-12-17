// Поиск на доске Задачника, серверная часть (встреча 17.12, чистая — features/tasker/search.ts): для задач по сделке
// дочитываем то, чего нет в ответе, — товары и товарные группы сделки (sa.deals), адрес (deal_addresses — кэш адресов сделок Битрикса, system-БД; самовывоз не берём), телефоны клиента (номера
// звонков по сделке, va.calls) — и фильтруем по ?q= на сервере. В ответ скрытое НЕ уходит: телефоны только для матча.
// Сбой дочитки не валит доску — ищем по видимому.
import { analyticsDb, systemDb } from '@/lib/db/clients';
import { phoneKey } from '@/features/big-deals-kanban/engine/search';
import { matchTaskerQuery, taskerExtraText, type TaskerSearchExtra } from '../search';
import type { TaskerTask } from '../types';

const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> => {
  p.catch(() => {});
  return Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`timeout ${ms} мс`)), ms))]);
};

async function dealExtras(dealIds: number[]): Promise<Map<number, TaskerSearchExtra>> {
  const out = new Map<number, TaskerSearchExtra>();
  if (!dealIds.length) return out;
  const db = analyticsDb();
  const [deals, addrs, calls] = await Promise.all([
    withTimeout(db.query<{ deal_id: string; groups: string[] | null; products: string[] | null }>(
      `SELECT d.deal_id::text AS deal_id,
              (SELECT array_agg(DISTINCT g) FROM (
                 SELECT d.head_group_name AS g
                 UNION SELECT p->>'head_group_name' FROM jsonb_array_elements(coalesce(d.products, '[]'::jsonb)) p) x
                WHERE g IS NOT NULL) AS groups,
              (SELECT array_agg(DISTINCT p->>'name') FROM jsonb_array_elements(coalesce(d.products, '[]'::jsonb)) p
                WHERE nullif(btrim(p->>'name'), '') IS NOT NULL) AS products
         FROM sa.deals d WHERE d.deal_id = ANY($1::bigint[])`, [dealIds]), 8000)
      .catch(e => { console.warn('[tasker] поиск: sa.deals', e instanceof Error ? e.message : e); return { rows: [] }; }),
    // Отдельный запрос со своим catch: нет таблицы / сбой — товары и телефоны всё равно ищутся.
    withTimeout(systemDb().query<{ deal_id: string; address: string | null }>(
      `SELECT deal_id::text AS deal_id, string_agg(DISTINCT address, ' \n ') AS address
         FROM deal_addresses
        WHERE deal_id = ANY($1::bigint[]) AND found AND NOT coalesce(is_pickup, false) AND nullif(btrim(address), '') IS NOT NULL
        GROUP BY deal_id`, [dealIds]), 8000)
      .catch(e => { console.warn('[tasker] поиск: адреса', e instanceof Error ? e.message : e); return { rows: [] }; }),
    // Номера клиента — из звонков по сделке; служебные строки n8n не берём (failed_at_stage IS NULL, CLAUDE.md «va.calls»).
    withTimeout(db.query<{ deal_id: string; phones: string[] | null }>(
      `SELECT c.deal_id::text AS deal_id, array_agg(DISTINCT c.phone_number) AS phones
         FROM va.calls c WHERE c.deal_id = ANY($1::bigint[]) AND c.failed_at_stage IS NULL AND c.phone_number IS NOT NULL
        GROUP BY c.deal_id`, [dealIds]), 8000)
      .catch(e => { console.warn('[tasker] поиск: телефоны', e instanceof Error ? e.message : e); return { rows: [] }; }),
  ]);
  const phones = new Map<number, string[]>();
  for (const r of calls.rows) {
    const keys = (r.phones ?? []).map(phoneKey).filter((x): x is string => !!x);
    if (keys.length) phones.set(Number(r.deal_id), [...new Set(keys)].slice(0, 10));
  }
  const address = new Map(addrs.rows.map(r => [Number(r.deal_id), r.address]));
  const goods = new Map(deals.rows.map(r => [Number(r.deal_id), r]));
  for (const id of dealIds) {
    const g = goods.get(id);
    const text = taskerExtraText({ products: g?.products, groups: g?.groups, address: address.get(id) ?? null });
    const p = phones.get(id) ?? [];
    if (text || p.length) out.set(id, { text, phones: p });
  }
  return out;
}

const dealOf = (t: TaskerTask) => t.dealId ?? t.deal?.dealId ?? null;

/** Задачи, подходящие под строку поиска (видимое + скрытое по сделке). Пустой запрос — все. */
export async function filterTasksByQuery(tasks: TaskerTask[], q: string): Promise<TaskerTask[]> {
  if (!q.trim()) return tasks;
  const ids = [...new Set(tasks.map(dealOf).filter((x): x is number => !!x))];
  const extras = await dealExtras(ids).catch(() => new Map<number, TaskerSearchExtra>());
  return tasks.filter(t => { const d = dealOf(t); return matchTaskerQuery(t, q, d ? extras.get(d) : null); });
}

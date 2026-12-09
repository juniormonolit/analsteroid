// Отметка «Товары КЦ в сделке» для списка сделок разбивки (DealsTable) — серверная часть.
// Правило — classifyKcGoods (lib/reports/kcGoods.ts), здесь только чтение данных: один запрос по
// id сделок списка (≤ 1000) + таблица соответствий (кэш 60 с). Без N+1.
//
// До наката миграции 325 таблицы нет — отметок просто не будет (null), список сделок не падает.

import type { Pool } from 'pg';
import { buildKcGoodsIndex, classifyKcGoods, type KcGoodsIndex, type KcGoodsMapRow, type KcGoodsMark } from './kcGoods';

export interface KcGoodsDealMark extends KcGoodsMark {
  /** Название КЦ-категории сделки («Щебень, ЩПС…»), null — категории нет. */
  kcName: string | null;
}

let cache: { at: number; idx: KcGoodsIndex } | null = null;
const TTL_MS = 60_000;

export function invalidateKcGoodsMapCache() { cache = null; }

export async function loadKcGoodsIndex(db: Pool): Promise<KcGoodsIndex | null> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.idx;
  try {
    const r = await db.query<{ pg: string; hg: string; pat: string | null }>(
      `SELECT product_group_id::text AS pg, head_group_id::text AS hg, name_pattern AS pat FROM public.kc_goods_map`);
    const rows: KcGoodsMapRow[] = r.rows.map(x => ({ productGroupId: x.pg, headGroupId: x.hg, namePattern: x.pat }));
    const idx = buildKcGoodsIndex(rows);
    cache = { at: Date.now(), idx };
    return idx;
  } catch (e) {
    // 42P01 — таблицы ещё нет (миграция 325 не накачена): без отметок.
    if ((e as { code?: string }).code === '42P01') return null;
    throw e;
  }
}

/** Отметки по id сделок. null — соответствий нет (таблица не создана). */
export async function fetchKcGoodsMarks(db: Pool, dealIds: string[]): Promise<Map<string, KcGoodsDealMark> | null> {
  if (dealIds.length === 0) return new Map();
  const idx = await loadKcGoodsIndex(db);
  if (!idx) return null;
  // Только поля позиций, нужные правилу (названия товаров — не ПДн, но лишнего не тащим).
  const r = await db.query<{ deal_id: string; pg_id: string | null; pg_name: string | null; lines: unknown }>(
    `SELECT d.deal_id::text AS deal_id, d.product_group_id::text AS pg_id, pg.name AS pg_name,
            (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                      'name', p->>'name', 'head_group_id', p->>'head_group_id', 'head_group_name', p->>'head_group_name',
                      'sum', p->>'sum', 'price', p->>'price', 'quantity', p->>'quantity')), '[]'::jsonb)
               FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d.products) = 'array' THEN d.products ELSE '[]'::jsonb END) p
            ) AS lines
       FROM sa.deals d
       LEFT JOIN sa.product_groups pg ON pg.id = d.product_group_id
      WHERE d.deal_id = ANY($1::bigint[])`,
    [dealIds.filter(id => /^\d+$/.test(id))],
  );
  const out = new Map<string, KcGoodsDealMark>();
  for (const row of r.rows) {
    out.set(row.deal_id, { ...classifyKcGoods(idx, row.pg_id, row.lines), kcName: row.pg_name });
  }
  return out;
}

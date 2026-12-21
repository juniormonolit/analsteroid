// Чтение копии Базы поставщиков (миграция 326) для окна запроса логисту: позиции запроса → товары номенклатуры
// (match.ts) → закупки 1С и котировки снабжения. Индекс имён — в памяти процесса, пересобирается, когда сменился
// supdb_meta.loaded_at (импорт ночью), не чаще раза в 5 минут проверяет. ПДн внутри — не логировать.
import type { Pool } from 'pg';
import { buildIndex, matchPosition, type SupIndex } from './match';
import type { LogistSuppliersResponse, SupContact, SupPosition, SupPurchase, SupQuote } from './contract';

export interface PositionInput { name: string; source: 'task' | 'deal'; kind: 'product' | 'service'; qtyText: string | null }

interface Cached { loadedAt: string | null; builtAt: string | null; index: SupIndex; checkedAt: number }
let cache: Cached | null = null;
let building: Promise<Cached | null> | null = null;
const CHECK_MS = 5 * 60_000;

/** 42P01 — миграция не накатана: блок «база не загружена», окно не падает. */
const missing = (e: unknown) => (e as { code?: string })?.code === '42P01';

async function meta(db: Pool): Promise<{ loadedAt: string | null; builtAt: string | null }> {
  const r = await db.query<{ key: string; value: string }>(`SELECT key, value FROM supdb_meta WHERE key IN ('loaded_at', 'built')`);
  const m = new Map(r.rows.map(x => [x.key, x.value]));
  return { loadedAt: m.get('loaded_at') ?? null, builtAt: m.get('built') ?? null };
}

async function loadIndex(db: Pool): Promise<Cached | null> {
  if (cache && Date.now() - cache.checkedAt < CHECK_MS) return cache;
  if (building) return building;
  building = (async () => {
    try {
      const m = await meta(db);
      if (!m.loadedAt) return (cache = null);
      if (cache && cache.loadedAt === m.loadedAt) { cache.checkedAt = Date.now(); return cache; }
      // Только товары, по которым есть закупки или котировки: остальным нечего показать.
      const r = await db.query<{ id: number; name: string; unit: string | null; weight: string }>(`
        SELECT p.id, p.name, p.unit, COALESCE(pu.docs, 0) + COALESCE(q.n, 0) AS weight
          FROM supdb_products p
          LEFT JOIN (SELECT product_id, sum(docs) AS docs FROM supdb_purchases GROUP BY 1) pu ON pu.product_id = p.id
          LEFT JOIN (SELECT product_id, count(*) AS n FROM supdb_quotes GROUP BY 1) q ON q.product_id = p.id
         WHERE pu.docs IS NOT NULL OR q.n IS NOT NULL`);
      const index = buildIndex(r.rows.map(x => ({ id: Number(x.id), name: x.name, unit: x.unit, weight: Number(x.weight) })));
      return (cache = { ...m, index, checkedAt: Date.now() });
    } catch (e) {
      if (missing(e)) return (cache = null);
      throw e;
    } finally {
      building = null;
    }
  })();
  return building;
}

/** Регион проекта снабжения («МСК», «СПБ», «Санкт-Петербург»…) → регион данных («МСК», «СПб», «КРД», «ЕКБ»). */
export function dataRegion(r: string | null | undefined): string | null {
  const x = String(r ?? '').trim().toLowerCase();
  if (!x) return null;
  if (/^(спб|питер|санкт|с-пб|лен)/.test(x)) return 'СПб';
  if (/^(мск|моск)/.test(x)) return 'МСК';
  if (/^(крд|красн)/.test(x)) return 'КРД';
  if (/^(екб|екат|свердл)/.test(x)) return 'ЕКБ';
  return null;
}

const contactOf = (name: string | null, phone: string | null, email: string | null): SupContact | null =>
  name || phone || email ? { name, phone, email } : null;
const numOrNull = (v: unknown) => (v == null ? null : Number(v));
const iso = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

const MAX_PURCHASES = 30;
const MAX_QUOTES = 15;

/**
 * Сортировка закупок/котировок: сначала самый близкий товар (при «похожих» — по score сопоставления, правка владельца 17.12:
 * свежая закупка далёкого кандидата не должна обгонять ближайший), внутри товара — свой регион первым,
 * дальше свежая последняя закупка, при равной дате — дешевле. Без closeness (или при точном совпадении, где все score = 1)
 * — прежний порядок.
 */
export function sortPurchases<T extends { productId?: number; sameRegion: boolean; lastDate: string | null; lastPrice: number | null }>(
  xs: T[], closeness?: Map<number, number>,
): T[] {
  const near = (x: T) => (closeness && x.productId != null ? closeness.get(x.productId) ?? 0 : 0);
  return xs.sort((a, b) =>
    near(b) - near(a)
    || Number(b.sameRegion) - Number(a.sameRegion)
    || String(b.lastDate ?? '').localeCompare(String(a.lastDate ?? ''))
    || (a.lastPrice ?? Infinity) - (b.lastPrice ?? Infinity));
}

export async function buildSuppliers(db: Pool, positions: PositionInput[], opts: { region: string | null; taskUrl: (id: number) => string; tripCost: number }): Promise<LogistSuppliersResponse> {
  const region = dataRegion(opts.region);
  const c = await loadIndex(db);
  if (!c) return { available: false, region, loadedAt: null, builtAt: null, positions: [], tripCost: opts.tripCost };

  const matched = positions.map(p => ({ p, m: matchPosition(c.index, p.name) }));
  const ids = [...new Set(matched.flatMap(x => x.m.hits.map(h => h.id)))];
  const [pur, quo] = ids.length ? await Promise.all([
    db.query(`
      SELECT pu.product_id, pu.supplier_id, pu.region, pu.docs, pu.qty, pu.avg_price, pu.last_price, pu.last_date,
             s.name, s.inn, s.contact_name, s.contact_phone, s.contact_email
        FROM supdb_purchases pu JOIN supdb_suppliers s ON s.id = pu.supplier_id
       WHERE pu.product_id = ANY($1::int[])`, [ids]),
    db.query(`
      SELECT q.id, q.product_id, q.region, q.quote_date, q.price, q.cash, q.task_id, q.employee,
             COALESCE(s.name, q.supplier_text, '—') AS name, s.inn, s.contact_name, s.contact_phone, s.contact_email
        FROM supdb_quotes q LEFT JOIN supdb_suppliers s ON s.id = q.supplier_id
       WHERE q.product_id = ANY($1::int[])
       ORDER BY q.quote_date DESC, q.id DESC`, [ids]),
  ]) : [{ rows: [] }, { rows: [] }];

  const purBy = new Map<number, SupPurchase[]>();
  for (const r of pur.rows) {
    const x: SupPurchase = {
      productId: Number(r.product_id), supplierId: Number(r.supplier_id), supplier: r.name, inn: r.inn ?? null, region: r.region,
      sameRegion: !!region && r.region === region, lastPrice: numOrNull(r.last_price), lastDate: iso(r.last_date),
      avgPrice: numOrNull(r.avg_price), docs: Number(r.docs), qty: Number(r.qty),
      contact: contactOf(r.contact_name, r.contact_phone, r.contact_email),
    };
    const l = purBy.get(x.productId);
    if (l) l.push(x); else purBy.set(x.productId, [x]);
  }
  const quoBy = new Map<number, SupQuote[]>();
  for (const r of quo.rows) {
    const taskId = r.task_id == null ? null : Number(r.task_id);
    const x: SupQuote = {
      id: Number(r.id), productId: Number(r.product_id), supplier: r.name, inn: r.inn ?? null, region: r.region ?? null,
      sameRegion: !!region && r.region === region, date: iso(r.quote_date)!, price: Number(r.price), cash: !!r.cash,
      taskId, taskUrl: taskId ? opts.taskUrl(taskId) : null, employee: r.employee ?? null,
      contact: contactOf(r.contact_name, r.contact_phone, r.contact_email),
    };
    const l = quoBy.get(x.productId);
    if (l) l.push(x); else quoBy.set(x.productId, [x]);
  }

  const out: SupPosition[] = matched.map(({ p, m }) => {
    const prodIds = m.hits.map(h => h.id);
    const closeness = new Map(m.hits.map(h => [h.id, h.score]));
    const purchases = sortPurchases(prodIds.flatMap(id => purBy.get(id) ?? []), closeness);
    const quotes = prodIds.flatMap(id => quoBy.get(id) ?? [])
      .sort((a, b) => (closeness.get(b.productId) ?? 0) - (closeness.get(a.productId) ?? 0)
        || Number(b.sameRegion) - Number(a.sameRegion) || b.date.localeCompare(a.date) || a.price - b.price);
    return {
      name: p.name, source: p.source, kind: p.kind, qtyText: p.qtyText, match: m.kind,
      products: m.hits.map(h => ({ id: h.id, name: h.name, unit: h.unit, ...(m.kind === 'similar' ? { score: h.score } : {}) })),
      purchases: purchases.slice(0, MAX_PURCHASES), morePurchases: Math.max(0, purchases.length - MAX_PURCHASES),
      quotes: quotes.slice(0, MAX_QUOTES),
    };
  });
  return { available: true, region, loadedAt: c.loadedAt, builtAt: c.builtAt, positions: out, tripCost: opts.tripCost };
}

/** Позиции запроса: таблица описания задачи, потом товары сделки, которых в описании нет (без дублей по имени). */
export function mergePositions(task: PositionInput[], deal: PositionInput[]): PositionInput[] {
  const out: PositionInput[] = [];
  const seen = new Set<string>();
  for (const p of [...task, ...deal]) {
    const k = p.name.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  return out.slice(0, 40);
}

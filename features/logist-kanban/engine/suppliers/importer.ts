// Импорт копии Базы поставщиков в system (миграция 326): data3.json + suppliers.db → supdb_* одной транзакцией
// (старое удаляется, новое вставляется; упало — остаётся прежняя копия). Только чтение источника.
//
// Формат data3.json (сверено с кодом сборщика Базы поставщиков, refresh/refresh.py и logisti_quotes.py, 10.12):
//   prod[i]  = [имя1, имя2, catIdx, ед.]                     — товар, полное имя = имя1 + ' ' + имя2;
//   cats[c]  = [название, родитель];
//   sup[i]   = [название, ИНН, тип, профиль, …];
//   pp[i]    = [[supIdx, rg, docs, qty, sum, avg, last, 'дд.мм.гг' первая, 'дд.мм.гг' последняя], …] — закупки 1С товара i;
//   regions  = ['СПб', 'МСК', 'КРД', 'ЕКБ'];  meta.dateBase = '2025-01-01', meta.uo = индекс управленческой орг. (нал);
//   quotes   = колонки ti, si, rg, dt (дни от dateBase), p, oi (uo → нал), e (→ qEmp), task, id, fx (поставщик текстом).
// suppliers.db (SQLite): sup_contacts по ИНН (основной: is_primary, канал заказа, не удалён), sup_cards.display_name.
//
// SQLite читается встроенным node:sqlite (Node ≥ 22.13) через process.getBuiltinModule — мимо сборщика Next.
import { readFile } from 'node:fs/promises';
import type { Pool, PoolClient } from 'pg';
import { normName } from './match';

type D3 = {
  prod: [string, string, number, string][];
  cats?: [string, number][];
  sup: unknown[][];
  pp: (number | string | null)[][][];
  regions: string[];
  meta: { dateBase: string; uo?: number; built?: string; loadedAt?: string; period?: string };
  quotes?: { ti: number[]; si: number[]; rg: number[]; dt: number[]; p: number[]; oi: number[]; e: number[]; task: string[]; id: number[]; fx?: string[] };
  qEmp?: string[];
};

export interface SupplierImportData {
  products: { id: number; name: string; norm: string; category: string | null; unit: string | null }[];
  suppliers: { id: number; name: string; inn: string | null; kind: string | null; profile: string | null; contactName: string | null; phone: string | null; email: string | null }[];
  purchases: { productId: number; supplierId: number; region: string; docs: number; qty: number; sum: number; avg: number | null; last: number | null; first: string | null; lastDate: string | null }[];
  quotes: { id: number; productId: number; supplierId: number | null; supplierText: string | null; region: string | null; date: string; price: number; cash: boolean; taskId: number | null; employee: string | null }[];
  meta: Record<string, string>;
}

const str = (v: unknown): string | null => {
  const s = v == null ? '' : String(v).trim();
  return s ? s : null;
};
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** 'дд.мм.гг' → 'YYYY-MM-DD'. */
function ddmmyy(s: unknown): string | null {
  const m = /^(\d{2})\.(\d{2})\.(\d{2}|\d{4})$/.exec(String(s ?? '').trim());
  if (!m) return null;
  const y = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${y}-${m[2]}-${m[1]}`;
}

function dayToDate(base: string, day: number): string {
  return new Date(Date.parse(`${base}T00:00:00Z`) + day * 86400_000).toISOString().slice(0, 10);
}

interface Contact { name: string | null; phone: string | null; email: string | null }

type SqliteDb = { prepare(sql: string): { all(...a: unknown[]): Record<string, unknown>[] }; close(): void };

/** Контакты и отображаемые имена поставщиков из suppliers.db (только чтение). */
export function readSuppliersDb(path: string): { contacts: Map<string, Contact>; names: Map<string, string> } {
  const mod = process.getBuiltinModule?.('node:sqlite') as { DatabaseSync: new (p: string, o?: { readOnly?: boolean }) => SqliteDb } | undefined;
  if (!mod) throw new Error('node:sqlite недоступен — нужен Node ≥ 22.13');
  const db = new mod.DatabaseSync(path, { readOnly: true });
  try {
    const contacts = new Map<string, Contact>();
    const rows = db.prepare(`
      SELECT c.id, c.inn, c.full_name, c.phone, c.email,
             (SELECT ch.address FROM sup_contact_channels ch WHERE ch.contact_id = c.id AND lower(ch.kind) = 'email' AND ch.address <> ''
               ORDER BY ch.is_primary DESC, ch.id LIMIT 1) AS ch_email
        FROM sup_contacts c
       WHERE c.deleted_at IS NULL AND c.inn <> ''
       ORDER BY c.inn, c.is_primary DESC, c.is_order_channel DESC, (c.phone <> '') DESC, c.id`).all();
    for (const r of rows) {
      const inn = String(r.inn).trim();
      if (contacts.has(inn)) continue;
      const c = { name: str(r.full_name), phone: str(r.phone), email: str(r.email) ?? str(r.ch_email) };
      if (c.name || c.phone || c.email) contacts.set(inn, c);
    }
    const names = new Map<string, string>();
    for (const r of db.prepare(`SELECT inn, display_name FROM sup_cards WHERE display_name <> ''`).all()) names.set(String(r.inn).trim(), String(r.display_name).trim());
    return { contacts, names };
  } finally {
    db.close();
  }
}

/** data3.json + контакты → строки таблиц. Без сети и БД (кроме чтения SQLite-файла вызывающим). */
export function buildImportData(d3: D3, extra: { contacts: Map<string, Contact>; names: Map<string, string> }): SupplierImportData {
  if (!Array.isArray(d3?.prod) || !Array.isArray(d3?.sup) || !Array.isArray(d3?.pp) || !d3?.meta?.dateBase) {
    throw new Error('data3.json: нет prod/sup/pp/meta.dateBase — формат архива изменился');
  }
  const regions = d3.regions ?? [];
  const cats = d3.cats ?? [];
  const products: SupplierImportData['products'] = d3.prod.map((p, id) => {
    const name = [p[0], p[1]].map(x => String(x ?? '').trim()).filter(Boolean).join(' ');
    return { id, name, norm: normName(name), category: str(cats[p[2]]?.[0]), unit: str(p[3]) };
  }).filter(p => p.name);

  const suppliers: SupplierImportData['suppliers'] = d3.sup.map((s, id) => {
    const inn = str(s[1]);
    const c = inn ? extra.contacts.get(inn) : undefined;
    return {
      id, name: (inn && extra.names.get(inn)) || String(s[0] ?? '').trim() || `Поставщик ${id}`, inn, kind: str(s[2]), profile: str(s[3]),
      contactName: c?.name ?? null, phone: c?.phone ?? null, email: c?.email ?? null,
    };
  });

  const purchases: SupplierImportData['purchases'] = [];
  const seenP = new Set<string>();
  d3.pp.forEach((list, productId) => {
    for (const r of list ?? []) {
      const supplierId = num(r[0]), rg = num(r[1]);
      if (supplierId == null || rg == null || !regions[rg]) continue;
      const key = `${productId}:${supplierId}:${rg}`;
      if (seenP.has(key)) continue;
      seenP.add(key);
      purchases.push({
        productId, supplierId, region: regions[rg], docs: num(r[2]) ?? 0, qty: num(r[3]) ?? 0, sum: num(r[4]) ?? 0,
        avg: num(r[5]), last: num(r[6]), first: ddmmyy(r[7]), lastDate: ddmmyy(r[8]),
      });
    }
  });

  const quotes: SupplierImportData['quotes'] = [];
  const Q = d3.quotes;
  if (Q?.ti?.length) {
    const emps = d3.qEmp ?? [];
    const seenQ = new Set<number>();
    for (let k = 0; k < Q.ti.length; k++) {
      const price = num(Q.p[k]);
      const day = num(Q.dt[k]);
      if (price == null || day == null || num(Q.id[k]) == null || seenQ.has(Q.id[k])) continue;
      seenQ.add(Q.id[k]);
      const task = Number(String(Q.task?.[k] ?? '').trim());
      quotes.push({
        id: Q.id[k], productId: Q.ti[k], supplierId: num(Q.si[k]), supplierText: str(Q.fx?.[k]),
        region: regions[Q.rg[k]] ?? null, date: dayToDate(d3.meta.dateBase, day), price,
        cash: d3.meta.uo != null && Q.oi[k] === d3.meta.uo, taskId: Number.isFinite(task) && task > 0 ? task : null,
        employee: str(emps[Q.e[k]]),
      });
    }
  }
  const meta: Record<string, string> = {
    built: String(d3.meta.built ?? ''), period: String(d3.meta.period ?? ''), source_loaded_at: String(d3.meta.loadedAt ?? ''),
    products: String(products.length), suppliers: String(suppliers.length), purchases: String(purchases.length), quotes: String(quotes.length),
  };
  return { products, suppliers, purchases, quotes, meta };
}

export async function readArchive(data3Path: string, sqlitePath: string): Promise<SupplierImportData> {
  const d3 = JSON.parse(await readFile(data3Path, 'utf8')) as D3;
  return buildImportData(d3, readSuppliersDb(sqlitePath));
}

const CHUNK = 5000;

/** Колонки → INSERT … SELECT FROM unnest($1::t[], …) пачками. */
async function bulk(c: PoolClient, table: string, cols: [string, string][], rows: unknown[][]): Promise<void> {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK);
    const arrays = cols.map((_, j) => part.map(r => r[j]));
    await c.query(
      `INSERT INTO ${table} (${cols.map(x => x[0]).join(', ')}) SELECT * FROM unnest(${cols.map((x, j) => `$${j + 1}::${x[1]}[]`).join(', ')})`,
      arrays);
  }
}

export interface ImportSummary { products: number; suppliers: number; purchases: number; quotes: number; ms: number }

/** Полная перезаливка supdb_* одной транзакцией. */
export async function writeImport(pool: Pool, data: SupplierImportData): Promise<ImportSummary> {
  const t0 = Date.now();
  if (data.products.length < 100 || data.purchases.length < 100) {
    throw new Error(`подозрительно мало данных (товаров ${data.products.length}, закупок ${data.purchases.length}) — копию не трогаю`);
  }
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query("SET LOCAL statement_timeout = '5min'");
    await c.query('DELETE FROM supdb_quotes; DELETE FROM supdb_purchases; DELETE FROM supdb_suppliers; DELETE FROM supdb_products; DELETE FROM supdb_meta');
    await bulk(c, 'supdb_products', [['id', 'int'], ['name', 'text'], ['name_norm', 'text'], ['category', 'text'], ['unit', 'text']],
      data.products.map(p => [p.id, p.name, p.norm, p.category, p.unit]));
    await bulk(c, 'supdb_suppliers', [['id', 'int'], ['name', 'text'], ['inn', 'text'], ['kind', 'text'], ['profile', 'text'], ['contact_name', 'text'], ['contact_phone', 'text'], ['contact_email', 'text']],
      data.suppliers.map(s => [s.id, s.name, s.inn, s.kind, s.profile, s.contactName, s.phone, s.email]));
    await bulk(c, 'supdb_purchases', [['product_id', 'int'], ['supplier_id', 'int'], ['region', 'text'], ['docs', 'int'], ['qty', 'numeric'], ['sum', 'numeric'], ['avg_price', 'numeric'], ['last_price', 'numeric'], ['first_date', 'date'], ['last_date', 'date']],
      data.purchases.map(p => [p.productId, p.supplierId, p.region, p.docs, p.qty, p.sum, p.avg, p.last, p.first, p.lastDate]));
    await bulk(c, 'supdb_quotes', [['id', 'int'], ['product_id', 'int'], ['supplier_id', 'int'], ['supplier_text', 'text'], ['region', 'text'], ['quote_date', 'date'], ['price', 'numeric'], ['cash', 'boolean'], ['task_id', 'bigint'], ['employee', 'text']],
      data.quotes.map(q => [q.id, q.productId, q.supplierId, q.supplierText, q.region, q.date, q.price, q.cash, q.taskId, q.employee]));
    const meta = { ...data.meta, loaded_at: new Date().toISOString() };
    await bulk(c, 'supdb_meta', [['key', 'text'], ['value', 'text']], Object.entries(meta).map(([k, v]) => [k, v]));
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
  return { products: data.products.length, suppliers: data.suppliers.length, purchases: data.purchases.length, quotes: data.quotes.length, ms: Date.now() - t0 };
}

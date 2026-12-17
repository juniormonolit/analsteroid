// Разбор для открытия формы «Ответить на запрос» (MONOLITIKA_BUTTON.md, п. 3). Чистые функции без сети.
//   • DESCRIPTION дела задачи: «Цена которую предлагают конкуренты», «Комментарий», «Форма оплаты» — два формата:
//     [B]Метка:[/B] значение (новые задачи, BBCode) и <strong>Метка:</strong> значение (старые, HTML);
//   • товары: таблица описания задачи ([TABLE] — готовый разбор description.ts, или HTML-тег table) с заголовками
//     «товар», «кол», «наша цена»; нет таблицы — товары сделки (crm.deal.productrows.get, это делает open.ts).
import { parseMoney, parseQty, parseTaskDescription, productRows } from '../tasks/description';
import type { AnswerSourceItem, PayForm } from './contract';

const decode = (s: string) => s
  .replace(/&nbsp;/gi, ' ').replace(/&quot;/gi, '"').replace(/&#0?39;|&apos;/gi, "'")
  .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&amp;/gi, '&');

const LABEL_OPEN = '\u0001', LABEL_CLOSE = '\u0002';

/** Текст с отмеченными жирными метками «X:» (BB и HTML), остальная разметка снята, переносы сохранены. */
function marked(raw: string): string {
  return decode(String(raw ?? '').replace(/\r/g, '')
    // жирная метка: [B]X:[/B], [B]X[/B]:, <strong>X:</strong>, <b>X</b>:
    .replace(/\[b\]\s*([^[\]]{2,80}?)\s*(:?)\s*\[\/b\]\s*(:?)/gi, (_m, l: string, c1: string, c2: string) => (c1 || c2) ? `${LABEL_OPEN}${l.trim()}${LABEL_CLOSE}` : l)
    .replace(/<(strong|b)\b[^>]*>\s*([^<]{2,80}?)\s*(:?)\s*<\/\1>\s*(:?)/gi, (_m, _t, l: string, c1: string, c2: string) => (c1 || c2) ? `${LABEL_OPEN}${l.trim()}${LABEL_CLOSE}` : l)
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>|<\/tr>/gi, '\n')
    .replace(/\[br\]/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\[\/?[a-z]+(=[^\]]*)?\]/gi, ''));
}

/** Поля «Метка: значение» по жирным меткам. Ключ — метка в нижнем регистре. */
export function labeledFields(raw: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of marked(raw).split(LABEL_OPEN).slice(1)) {
    const i = part.indexOf(LABEL_CLOSE);
    if (i < 0) continue;
    const label = part.slice(0, i).replace(/:$/, '').trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');
    const value = part.slice(i + 1).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!out.has(label)) out.set(label, value);
  }
  return out;
}

/** «Безнал» проверяется первым: в нём есть «нал». Не указана — «Нал». */
export function normalizePayForm(v: string | null | undefined): PayForm {
  const s = String(v ?? '').toLowerCase().replace(/[\s.-]/g, '');
  if (s.includes('безнал')) return 'Безнал';
  return 'Нал';
}

export interface ActivityInfo { paymentForm: PayForm; competitorPrice: string | null; comment: string | null }

const firstOf = (f: Map<string, string>, re: RegExp) => [...f.entries()].find(([k]) => re.test(k))?.[1] ?? null;
const emptyish = (s: string | null) => (s == null || !s.trim() || /^(нет|-|—)$/i.test(s.trim()) ? null : s.trim());

/** DESCRIPTION дела задачи → форма оплаты, цена конкурентов, комментарий. */
export function parseActivityDescription(raw: string | null | undefined): ActivityInfo {
  const f = labeledFields(String(raw ?? ''));
  return {
    paymentForm: normalizePayForm(firstOf(f, /^форма оплаты/)),
    competitorPrice: emptyish(firstOf(f, /^цена,? которую предлагают конкуренты|^цена конкурент/)),
    comment: emptyish(firstOf(f, /^комментари/)),
  };
}

// ── товары из описания задачи ───────────────────────────────────────────────

const isGoodsHead = (head: string[]) => {
  const h = head.map(x => x.toLowerCase());
  return h.some(x => /товар|наименование|продукция/.test(x)) && h.some(x => /^кол/.test(x)) && h.some(x => /наша цена/.test(x));
};

/** HTML-таблицы описания (старые задачи, тег table): строки → ячейки текстом. */
export function htmlTables(raw: string): string[][][] {
  const out: string[][][] = [];
  for (const t of String(raw ?? '').matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    const rows: string[][] = [];
    for (const tr of t[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [...tr[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)]
        .map(c => decode(c[1].replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim());
      if (cells.some(Boolean)) rows.push(cells);
    }
    if (rows.length) out.push(rows);
  }
  return out;
}

/** Позиции из таблицы описания задачи. Пусто — таблицы нет (тогда берутся товары сделки). */
export function itemsFromDescription(raw: string | null | undefined): AnswerSourceItem[] {
  const src = String(raw ?? '');
  // BB: готовый разбор окна (description.ts) — только товарная таблица с «Наша цена».
  const fields = parseTaskDescription(src);
  const goodsFields = fields.filter(f => f.table && isGoodsHead(f.table.head));
  const bb = productRows(goodsFields).filter(r => r.kind === 'product');
  if (bb.length) return bb.map(r => ({ name: r.name, qty: r.qty, unit: r.unit, price: r.price, productId: null, ...(r.competitorPrice ? { competitorPrice: r.competitorPrice } : {}) }));
  // HTML: колонки по порядку — название, количество с единицей, наша цена.
  for (const rows of htmlTables(src)) {
    if (!isGoodsHead(rows[0])) continue;
    const head = rows[0].map(x => x.toLowerCase());
    const iName = Math.max(0, head.findIndex(x => /товар|наименование|продукция/.test(x)));
    const iQty = head.findIndex(x => /^кол/.test(x));
    const iPrice = head.findIndex(x => /наша цена/.test(x));
    const items = rows.slice(1).filter(r => (r[iName] ?? '').trim()).map(r => {
      const q = parseQty(r[iQty] ?? '');
      return { name: r[iName].trim(), qty: q.qty, unit: q.unit, price: parseMoney(r[iPrice] ?? ''), productId: null };
    });
    if (items.length) return items;
  }
  return [];
}

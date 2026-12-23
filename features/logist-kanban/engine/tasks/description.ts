// Разбор описания задачи-запроса логисту (его пишет бизнес-процесс): поля «[b]Метка:[/b] значение» и BB-таблицы
// внутри полей — «Продукция из товаров» (Товар / Кол-во / Наша цена / Сумма / Цена конкурента), «Доставка и услуги»
// (Наименование / Кол-во / Цена). Чистые функции без сети и БД: нужны карточке (таблица вместо склейки — баг прода
// 10.12, задача 186766: «ТоварКол-воНаша ценаСумма…») и следующему шагу — блоку «Поставщики и закупки», который ищет
// закупки по позициям (productRows). Проверки — __tests__/assert-description.ts на реальных описаниях (обезличены).
//
// Поля режутся тем же правилом, что у больших чеков (big-deals-kanban/engine/taskDetails.ts parseDescription), но
// значение не схлопывается в текст: таблица остаётся таблицей. Нумерованные «1. …» в нетабличных полях — вопросы БП,
// их из значений убираем, как там же.
import { parseBb, type Inline } from '@/features/big-deals-kanban/engine/bb';

export interface DescTable { head: string[]; rows: string[][] }
export interface DescField {
  label: string;
  /** Текст поля. У табличного — строки «ячейка · ячейка · …» (для поиска и текстовых потребителей). */
  value: string;
  /** Таблица из поля, если была ([TABLE]); заголовок — первая строка. Несколько таблиц в поле — склеены по строкам,
   *  если у них одинаковая шапка, иначе берётся первая. */
  table?: DescTable;
}

/** Позиция из таблицы: товар или услуга. Числа — рубли; null — «не указана» / пусто / не число. */
export interface DescProductRow {
  kind: 'product' | 'service';
  name: string;
  /** Как в описании: «200 м3», «1 рул». */
  qtyText: string;
  qty: number | null;
  unit: string | null;
  price: number | null;
  sum: number | null;
  competitorPrice: number | null;
}

const FIELD_RE = /\[b\]\s*([^\[\]:]{2,60}):\s*\[\/b\]([\s\S]*?)(?=\[b\]\s*[^\[\]:]{2,60}:\s*\[\/b\]|$)/gi;
const DEAL_LINK = /https?:\/\/\S+\/crm\/deal\/details\/\d+\/?/g;
const QRE = /^\s*\d{1,2}[.)]\s+(.{3,300})$/;

/** Инлайн-дерево → текст с переносами (ссылки — их текстом, [USER] — именем). */
function textOf(c: Inline[]): string {
  return c.map(n => (n.t === 'text' ? n.v : n.t === 'br' ? '\n' : 'c' in n ? textOf(n.c) : '')).join('');
}
const cell = (c: Inline[]) => textOf(c).replace(/\s+/g, ' ').trim();

/** Текст значения без BB (таблицы — строками «a · b · c»). */
function plain(raw: string): string {
  return parseBb(raw).map(b => (b.t === 'inline' ? textOf(b.c) : b.rows.map(r => r.map(cell).join(' · ')).join('\n'))).join('\n');
}

function tableOf(raw: string): DescTable | undefined {
  const tables = parseBb(raw).filter((b): b is Extract<typeof b, { t: 'table' }> => b.t === 'table')
    .map(b => b.rows.map(r => r.map(cell)).filter(r => r.some(Boolean)))
    .filter(rows => rows.length > 0);
  if (!tables.length) return undefined;
  const [first, ...rest] = tables;
  const head = first[0];
  const rows = first.slice(1);
  for (const t of rest) if (t[0].join('|') === head.join('|')) rows.push(...t.slice(1));
  return { head, rows };
}

/** Поля описания по порядку. Таблица — в field.table, текст — построчно в value. */
export function parseTaskDescription(raw: string): DescField[] {
  const src = String(raw ?? '').replace(/\r/g, '');
  const out: DescField[] = [];
  for (const m of src.matchAll(FIELD_RE)) {
    const label = m[1].trim();
    const body = m[2];
    const table = /\[table\]/i.test(body) ? tableOf(body) : undefined;
    let value = plain(body).replace(DEAL_LINK, '');
    // В товарах и таблицах нумерацию не трогаем — там позиции, не вопросы БП.
    if (!table && !/^товары/i.test(label)) value = value.split('\n').filter(l => !QRE.test(l)).join('\n');
    value = value.replace(/\n{3,}/g, '\n\n').trim();
    out.push(table ? { label, value, table } : { label, value });
  }
  return out;
}

/** Описание целиком текстом (для «Описание целиком»): BB снят, таблицы — строками «a · b · c», не склейкой. */
export function descriptionText(raw: string): string {
  return plain(String(raw ?? '').replace(/\r/g, '')).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** «20 000.00 руб», «3778 руб», «2400», «1 520,50 ₽» → число; «не указана», «-», пусто → null. */
export function parseMoney(s: string): number | null {
  const t = s.replace(/\s| /g, '').replace(/руб\.?|₽|р\.?$/gi, '').replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  return Number(t);
}

/** «200 м3» → 200, «м3»; «1,5 т» → 1.5, «т»; «3 000 шт» → 3000, «шт». */
export function parseQty(s: string): { qty: number | null; unit: string | null } {
  const m = /^\s*(\d[\d\s ]*(?:[.,]\d+)?)\s*(.*)$/.exec(s);
  if (!m) return { qty: null, unit: s.trim() || null };
  return { qty: Number(m[1].replace(/\s| /g, '').replace(',', '.')), unit: m[2].trim() || null };
}

type Col = 'name' | 'qty' | 'price' | 'sum' | 'competitor';
function colOf(h: string): Col | null {
  const x = h.toLowerCase();
  if (/конкурент/.test(x)) return 'competitor';
  if (/^(товар|наименование|продукция|позиция)/.test(x)) return 'name';
  if (/^кол/.test(x)) return 'qty';
  if (/сумма/.test(x)) return 'sum';
  if (/цена/.test(x)) return 'price';
  return null;
}

/** Позиции из табличных полей: «Продукция из товаров» / «Товары» — товары, «Доставка и услуги» — услуги. */
export function productRows(fields: DescField[]): DescProductRow[] {
  const out: DescProductRow[] = [];
  for (const f of fields) {
    if (!f.table) continue;
    const kind: DescProductRow['kind'] | null = /(продукция|товар)/i.test(f.label) ? 'product' : /(доставка|услуг)/i.test(f.label) ? 'service' : null;
    if (!kind) continue;
    const idx = new Map<Col, number>();
    f.table.head.forEach((h, i) => { const c = colOf(h); if (c && !idx.has(c)) idx.set(c, i); });
    if (!idx.has('name')) continue;
    const at = (r: string[], c: Col) => (idx.has(c) ? r[idx.get(c)!] ?? '' : '');
    for (const r of f.table.rows) {
      const name = at(r, 'name');
      if (!name) continue;
      const qtyText = at(r, 'qty');
      out.push({
        kind, name, qtyText, ...parseQty(qtyText),
        price: parseMoney(at(r, 'price')), sum: parseMoney(at(r, 'sum')), competitorPrice: parseMoney(at(r, 'competitor')),
      });
    }
  }
  return out;
}

/** Тип запроса и «Сумма товаров» по описанию БП (доска, 17.12). Тип отсюда — ЗАПАСНОЙ: главный признак — поле задачи
 *  БП (load.ts kindOfUf), по описанию — только задачи без него (поставлены руками). «Есть цена дешевле» — хотя бы у одного ТОВАРА
 *  «Цена конкурента» > 0 и ниже «Нашей цены»; иначе (не указана / «Нет цены» / 0 / не ниже) — «запрос снабженцу».
 *  Сверено по 1638 задачам 17.11–17.12: 258 дешевле, 28 с ценой конкурента не ниже нашей, 1352 без цены.
 *  Описания нет (пустое) — kind null. Сумма — поле «Общая сумма по всем товарам», нет или 0 — сумма строк товаров. */
export function requestMetaOf(raw: string | null | undefined): { kind: 'cheaper' | 'supply' | null; goodsSum: number | null } {
  const src = String(raw ?? '');
  if (!src.trim()) return { kind: null, goodsSum: null };
  const fields = parseTaskDescription(src);
  const rows = productRows(fields).filter(r => r.kind === 'product');
  const cheaper = rows.some(r => r.competitorPrice != null && r.competitorPrice > 0 && r.price != null && r.price > 0 && r.competitorPrice < r.price);
  const total = fields.find(f => /^общая сумма по всем товарам/i.test(f.label));
  // БП бывает пишет «Общая сумма… 0.00 руб» при заполненных строках — тогда считаем по строкам.
  let goodsSum = total ? parseMoney(total.value) : null;
  if (!goodsSum && rows.some(r => r.sum)) goodsSum = rows.reduce((s, r) => s + (r.sum ?? 0), 0);
  return { kind: fields.length ? (cheaper ? 'cheaper' : 'supply') : null, goodsSum };
}

/** Поля описания для карточки логиста (Осипов, 23.12): комментарий менеджера — отдельно и сверху, условия (населённый
 *  пункт, цели, оплата…) — под ним; менеджер и общие суммы не нужны (менеджер — в шапке, суммы — в таблице товаров).
 *  Пустые и прочерки не показываем. Всё как написано — в «Описание целиком». */
export function logistBrief(fields: DescField[]): { comment: string | null; terms: DescField[] } {
  const text = fields.filter(f => !f.table && !/^[\s\-–—.]*$/.test(f.value));
  const isComment = (f: DescField) => /^комментарий/i.test(f.label);
  const comment = text.filter(isComment).map(f => f.value).join('\n\n');
  return { comment: comment || null, terms: text.filter(f => !isComment(f) && !/^(менеджер$|общая сумма)/i.test(f.label)) };
}

/** Сравнение с конкурентом по строкам товаров, где заполнена «Цена конкурента»: наша сумма и его сумма за те же
 *  количества. Нет количества — за единицу. null — цены конкурента нет ни у одной позиции. */
export interface CompetitorSummary { rows: number; of: number; ours: number; theirs: number; diff: number; pct: number }
export function competitorSummary(rows: DescProductRow[]): CompetitorSummary | null {
  const goods = rows.filter(r => r.kind === 'product');
  const cmp = goods.filter(r => (r.competitorPrice ?? 0) > 0 && (r.price ?? 0) > 0);
  if (!cmp.length) return null;
  const sum = (pick: (r: DescProductRow) => number) => cmp.reduce((s, r) => s + pick(r) * (r.qty || 1), 0);
  const ours = sum(r => r.price!), theirs = sum(r => r.competitorPrice!);
  return { rows: cmp.length, of: goods.length, ours, theirs, diff: ours - theirs, pct: ((ours - theirs) / ours) * 100 };
}

/** Правка «Цены конкурента» менеджером (владелец 23.12). index — номер строки среди товаров (kind = product),
 *  name — страховка: таблицу успели поменять в Битриксе → строка не та, не пишем. price null — цены нет. */
export interface CompetitorEdit { index: number; name: string; price: number | null }

/** Переписать в описании только ячейки «Цена конкурента»; всё остальное — байт в байт. null — таблица не та, что видел
 *  менеджер, или колонки нет. Результат перечитывается тем же разбором: не сошлось — тоже null. */
export function setCompetitorPrices(raw: string, edits: readonly CompetitorEdit[]): string | null {
  const before = productRows(parseTaskDescription(raw)).filter(r => r.kind === 'product');
  if (!edits.length || edits.some(e => before[e.index]?.name !== e.name)) return null;
  const want = new Map(edits.map(e => [e.index, e.price]));
  let n = 0;
  const field = /(\[b\]\s*([^\[\]:]{2,60}):\s*\[\/b\])([\s\S]*?)(?=\[b\]\s*[^\[\]:]{2,60}:\s*\[\/b\]|$)/gi;
  const next = raw.replace(field, (whole, head: string, label: string, body: string) => {
    if (!/(продукция|товар)/i.test(label) || !/\[table\]/i.test(body)) return whole;
    let nameCol = -1, col = -1;
    return head + body.replace(/\[tr\]([\s\S]*?)\[\/tr\]/gi, (tr: string) => {
      const cells = [...tr.matchAll(/(\[td\])([\s\S]*?)(\[\/td\])/gi)];
      const texts = cells.map(c => plain(c[2]).replace(/\s+/g, ' ').trim());
      const heads = texts.map(colOf);
      if (heads.includes('name') && heads.includes('competitor')) { nameCol = heads.indexOf('name'); col = heads.indexOf('competitor'); return tr; }
      if (col < 0 || !texts[nameCol]) return tr;
      const i = n++;
      const cellAt = cells[col];
      if (!want.has(i) || !cellAt) return tr;
      const price = want.get(i)!;
      const at = cellAt.index! + cellAt[1].length;
      return tr.slice(0, at) + (price == null ? 'не указана' : `${price} руб`) + tr.slice(at + cellAt[2].length);
    });
  });
  const after = productRows(parseTaskDescription(next)).filter(r => r.kind === 'product');
  const same = after.length === before.length && after.every((r, i) => r.name === before[i].name && r.price === before[i].price
    && r.competitorPrice === (want.has(i) ? want.get(i) : before[i].competitorPrice));
  return same ? next : null;
}

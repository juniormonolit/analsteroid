// Чистые сборщики отправки «Ответить на запрос» (MONOLITIKA_BUTTON.md, п. 5): товары сделки (read-merge-write),
// дело менеджеру, тело POST /api/logisti. Без сети — проверяется __tests__/assert-answer.ts.
import { keepInput, measureCodeOf, type BxProductRow, type BxRowInput } from '../bitrix/format';
import type { AnswerDealChange, AnswerRowInput, AnswerSendBody, PayForm } from './contract';
import { sameGoods } from './match';
import { round2, round6 } from './managerPrice';
import { rowSum } from './text';


type DealRowKey = { productId: number | null; name: string };
type AnswerKey = Pick<AnswerRowInput, 'bitrixId' | 'name' | 'sourceName'>;

/**
 * Какой строке сделки отвечает каждая строка ответа (индекс в existing или null — добавится). Один к одному: строка сделки
 * берётся не больше одного раза (до 17.12 строка ответа с ID товара сносила ВСЕ строки с этим ID). Порядок: строка с
 * названием позиции запроса (ей ответ и ставит цену) → с тем же названием, что у ответа → с тем же ID товара.
 * Названия — точное совпадение после нормализации (sameGoods), не похожесть.
 */
export function matchDealRows(existing: DealRowKey[], answer: AnswerKey[]): (number | null)[] {
  const taken = new Set<number>();
  const find = (ok: (e: DealRowKey) => boolean) => {
    const i = existing.findIndex((e, j) => !taken.has(j) && ok(e));
    return i >= 0 ? i : null;
  };
  return answer.map(r => {
    const i = (r.sourceName ? find(e => sameGoods(e.name, r.sourceName)) : null)
      ?? find(e => sameGoods(e.name, r.name))
      ?? (Number(r.bitrixId) > 0 ? find(e => e.productId === Number(r.bitrixId)) : null);
    if (i != null) taken.add(i);
    return i;
  });
}

/** Изменения товаров сделки: обновится цена / добавится / останется. Товар строки сделки ответ не меняет (правка 17.12). */
export function dealChanges(existing: DealRowKey[], answer: AnswerKey[]): AnswerDealChange[] {
  const m = matchDealRows(existing, answer);
  const used = new Set(m.filter((x): x is number => x != null));
  const out: AnswerDealChange[] = answer.map((r, i) => {
    const b = m[i] != null ? existing[m[i]!] : null;
    const after = { name: r.name, bitrixId: r.bitrixId };
    return b
      ? { kind: 'price' as const, before: { productId: b.productId, name: b.name }, after }
      : { kind: 'add' as const, before: null, after };
  });
  existing.forEach((e, j) => { if (!used.has(j)) out.push({ kind: 'keep', before: { productId: e.productId, name: e.name }, after: null }); });
  return out;
}

export const bxRowKey = (e: BxProductRow): DealRowKey => ({ productId: Number(e.PRODUCT_ID) > 0 ? Number(e.PRODUCT_ID) : null, name: String(e.PRODUCT_NAME ?? '') });

/**
 * crm.deal.productrows.set ЗАМЕНЯЕТ весь список, поэтому пишем его целиком: все строки сделки как были, и в строке своей
 * позиции запроса (matchDealRows) меняется ТОЛЬКО цена — на цену менеджера. Товар, название, ID, количество, единица,
 * налог строки сделки остаются (правка владельца 17.12: «а почему вообще нужно менять товар?» — задача 188861, где
 * похожая номенклатура подменила 6 плит). Номенклатура логиста уходит в базу ответов и в текст, не в сделку.
 * Позиции запроса, которой в сделке нет, — добавляется строка (номенклатура логиста; нет ID товара — PRODUCT_ID 0).
 */
export function mergeDealRows(existing: BxProductRow[], answer: AnswerRowInput[]): { rows: BxRowInput[]; kept: number; priced: number; added: number; changes: AnswerDealChange[] } {
  const m = matchDealRows(existing.map(bxRowKey), answer);
  const priceAt = new Map<number, number>();
  answer.forEach((r, i) => { if (m[i] != null) priceAt.set(m[i]!, round2(r.managerPrice)); });
  const rows: BxRowInput[] = existing.map((e, j) => {
    const out = keepInput(e);
    if (!priceAt.has(j)) return out;
    for (const k of ['PRICE_EXCLUSIVE', 'PRICE_NETTO', 'PRICE_BRUTTO', 'DISCOUNT_TYPE_ID', 'DISCOUNT_RATE', 'DISCOUNT_SUM'] as const) delete out[k];
    out.PRICE = priceAt.get(j)!;
    if (Number(e.PRODUCT_ID) > 0) out.CUSTOMIZED = 'Y'; // цена логиста, не каталожная
    return out;
  });
  const added = answer.filter((_, i) => m[i] == null).map(r => {
    const pid = Number(r.bitrixId) > 0 ? Number(r.bitrixId) : 0;
    const qty = r.qty != null && r.qty > 0 ? r.qty : 1;
    const out: BxRowInput = { PRODUCT_ID: pid, PRODUCT_NAME: r.name.trim().slice(0, 255), PRICE: round2(r.managerPrice), QUANTITY: qty };
    if (pid) out.CUSTOMIZED = 'Y'; // цена логиста, не каталожная
    const code = measureCodeOf(r.unit);
    if (code) out.MEASURE_CODE = code;
    if (r.unit) out.MEASURE_NAME = r.unit;
    return out;
  });
  return { rows: [...rows, ...added], kept: existing.length - priceAt.size, priced: priceAt.size, added: added.length, changes: dealChanges(existing.map(bxRowKey), answer) };
}

const lc = (s: string | null | undefined) => String(s ?? '').trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');

/** «Сегодня 09:00» по Москве, ISO с поясом. */
export function todayNineMsk(now = new Date()): string {
  return `${mskDate(now)}T09:00:00+03:00`;
}
export function mskDate(now = new Date()): string {
  return new Date(now.getTime() + 3 * 3600_000).toISOString().slice(0, 10);
}

export interface DealForActivity { ASSIGNED_BY_ID?: string | number | null; CONTACT_ID?: string | number | null; COMPANY_ID?: string | number | null }

/** Поля crm.activity.add «Связаться с клиентом». null — нет ни контакта, ни компании: дело не создаём. */
export function activityFields(dealId: number, deal: DealForActivity, text: string, now = new Date()): Record<string, unknown> | null {
  const contact = Number(deal.CONTACT_ID) || 0, company = Number(deal.COMPANY_ID) || 0;
  if (!contact && !company) return null;
  const at = todayNineMsk(now);
  return {
    OWNER_ID: dealId, OWNER_TYPE_ID: 2, TYPE_ID: 2,
    SUBJECT: 'Связаться с клиентом',
    DESCRIPTION: text,
    START_TIME: at, END_TIME: at,
    RESPONSIBLE_ID: Number(deal.ASSIGNED_BY_ID) || undefined,
    COMMUNICATIONS: [contact
      ? { ENTITY_ID: contact, ENTITY_TYPE: 'CONTACT', VALUE: 'example@example.com' }
      : { ENTITY_ID: company, ENTITY_TYPE: 'COMPANY', VALUE: 'example@example.com' }],
  };
}

export interface LogistiCtx {
  taskId: number;
  dealId: number;
  taskStatus: string;
  taskCreatedAt: string | null;
  responsible: { id: string; name: string } | null;
  creator: { id: string; name: string } | null;
  senderName: string;
  /** Позиции запроса (как у менеджера) — task_products / items_total_count. */
  taskProducts: string[];
  now?: Date;
}

/** Тело POST {сервис ответов}/api/logisti. Порядок полей строки СТРОГИЙ (п. 5.5), параллельные массивы — той же длины. */
export function logistiPayload(body: Pick<AnswerSendBody, 'rows' | 'paymentForm' | 'region'>, c: LogistiCtx) {
  const date = mskDate(c.now);
  const rows = body.rows.map(r => [
    date, String(c.taskId), c.senderName, r.bitrixId ?? '', r.name, r.production,
    String(round2(r.purchasePrice)), String(round2(r.managerPrice)), r.purchaseType, body.paymentForm, r.characteristic ?? '', r.unit,
  ]);
  const prices = body.rows.map(r => round2(r.managerPrice));
  const total = round2(body.rows.reduce((s, r) => s + rowSum(r), 0));
  return {
    region: body.region,
    rows,
    marginMultipliers: body.rows.map(r => (r.multipliers ? { nal: round6(r.multipliers.nal), unnal: round6(r.multipliers.unnal) } : null)),
    skipCalculatorFlags: body.rows.map(r => !!r.skipCalculator),
    newItemsRows: [] as unknown[],
    newItemsMarginMultipliers: [] as unknown[],
    allNamesMappings: body.rows
      .filter(r => r.sourceName && lc(r.sourceName) !== lc(r.name))
      .map(r => ({ was: r.sourceName!.trim(), became: r.name.trim() })),
    newItemsMappings: [] as unknown[],
    analyticsPayload: {
      task_id: c.taskId,
      deal_id: c.dealId,
      task_status: c.taskStatus,
      task_created_at: c.taskCreatedAt,
      responsible_id: c.responsible ? Number(c.responsible.id) : null,
      responsible_name: c.responsible?.name ?? null,
      creator_id: c.creator ? Number(c.creator.id) : null,
      creator_name: c.creator?.name ?? null,
      region: body.region,
      payment_method: body.paymentForm,
      task_products: c.taskProducts,
      productions: [...new Set(body.rows.map(r => r.production))],
      items_total_count: c.taskProducts.length || body.rows.length,
      items_selected_count: body.rows.length,
      total_sum: total,
      avg_price: prices.length ? round2(prices.reduce((s, p) => s + p, 0) / prices.length) : 0,
      min_price: prices.length ? Math.min(...prices) : 0,
      max_price: prices.length ? Math.max(...prices) : 0,
    },
  };
}

/** Проверка тела отправки. Возвращает текст ошибки или null. Количество форма не проверяет (п. 4). */
export function validateSend(b: AnswerSendBody | null | undefined): string | null {
  if (!b || !Array.isArray(b.rows) || !b.rows.length) return 'В ответе нет ни одной строки';
  if (b.rows.length > 100) return 'Слишком много строк в одном ответе';
  if (b.paymentForm !== 'Нал' && b.paymentForm !== 'Безнал') return 'Форма оплаты — Нал или Безнал';
  if (!/^(СПБ|МСК|КРД)$/i.test(String(b.region ?? ''))) return 'Не определён регион (СПБ / МСК / КРД)';
  for (const [i, r] of b.rows.entries()) {
    const n = `Строка ${i + 1}`;
    if (!r || typeof r.name !== 'string' || !r.name.trim()) return `${n}: не выбрана номенклатура`;
    if (typeof r.production !== 'string' || !r.production.trim()) return `${n}: не выбран поставщик`;
    if (typeof r.unit !== 'string' || !r.unit.trim()) return `${n}: не выбрана единица`;
    if (!(Number(r.purchasePrice) > 0)) return `${n}: закупочная цена должна быть больше 0`;
    if (!(Number(r.managerPrice) > 0)) return `${n}: нет цены менеджера`;
    if (r.purchaseType !== 'Нал' && r.purchaseType !== 'Безнал') return `${n}: тип закупки — Нал или Безнал`;
    const m = r.multipliers;
    // null — резервная матрица (маржа не загрузилась). Нижней границы 0,5 нет: маржа < 0 у коллег — настоящее значение.
    if (m !== null && (!m || !(m.nal > 0 && m.nal <= 20) || !(m.unnal > 0 && m.unnal <= 20))) return `${n}: некорректные множители маржи`;
    if (r.qty != null && !(Number(r.qty) >= 0)) return `${n}: некорректное количество`;
  }
  return null;
}

export type { PayForm };

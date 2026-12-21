// Варианты закупки по запросу (правка владельца 21.12): «группировать товары по поставщику и табами разбивать на
// варианты… показывать по умолчанию самый лучший (дешёвый и простой). Каждый заезд к новому поставщику — +5000 к чеку»
// (стоимость заезда — настройка админа, engine/suppliers/settings.ts). Чистая функция без сети — считает и UI, и тест.
//
// Вариант = набор поставщиков (до 4) + какая позиция у кого. Внутри набора каждая позиция — у самого дешёвого поставщика
// набора. Стоимость = Σ цена × кол-во + заезд × число поставщиков. Сравнение: сперва больше закрытых позиций (вариант с
// дырой хуже любого полного), потом дешевле, потом меньше поставщиков. Наборы, где кто-то из поставщиков не получил ни
// одной позиции, не рассматриваются: тот же расклад без него дешевле на заезд.
//
// В расчёте — только точные совпадения («покупали», match exact): похожие товары — подсказкой, не ценой.
// Предложение поставщика по позиции — самая свежая из его цен (последняя закупка 1С или котировка снабжения).
// Регион: по умолчанию только регион запроса; allRegions — все (тогда заезд к тому же поставщику в другом городе —
// отдельный заезд). Цены старше 90 дней помечаются (stale), но считаются.
import type { SupContact, SupPosition } from './contract';

export const DEFAULT_TRIP_COST = 5000;
/** Больше поставщиков в переборе не берём: C(30,4) ≈ 27 тыс. наборов — миллисекунды. */
const MAX_SUPPLIERS = 30;
const MAX_SET = 4;
const STALE_DAYS = 90;

export interface BasketLine {
  /** Индекс позиции в LogistSuppliersResponse.positions. */
  pos: number;
  name: string;
  qty: number;
  /** В запросе нет числа — посчитано как 1. */
  qtyAssumed: boolean;
  unit: string | null;
  price: number;
  sum: number;
  date: string | null;
  stale: boolean;
  /** Цена из закупки 1С или из котировки снабжения. */
  source: 'purchase' | 'quote';
  taskUrl: string | null;
  taskId: number | null;
  cash: boolean;
}

export interface BasketSupplier {
  key: string;
  supplier: string;
  inn: string | null;
  region: string | null;
  sameRegion: boolean;
  contact: SupContact | null;
  lines: BasketLine[];
  goods: number;
  trip: number;
  total: number;
}

export type BasketVariantKind = 'best' | 'single' | 'assembly' | 'alt';

export interface BasketVariant {
  key: string;
  kind: BasketVariantKind;
  /** Подпись вкладки. */
  label: string;
  /** Лучший вариант — он же «всё у одного» / «сборка». */
  alsoSingle: boolean;
  suppliers: BasketSupplier[];
  goods: number;
  trips: number;
  total: number;
  covered: number;
  /** Позиции (индексы), которые этот вариант не закрывает. */
  uncovered: number[];
  /** Экономия относительно «Всё у одного» (> 0 — дешевле). null — сравнивать не с чем или покрытие разное. */
  savingVsSingle: number | null;
  anyStale: boolean;
}

export interface BasketResult {
  variants: BasketVariant[];
  tripCost: number;
  /** Сколько позиций в запросе всего и сколько вообще есть у кого взять (точные совпадения с ценой). */
  positions: number;
  coverable: number;
  /** Позиции с match similar — в расчёте не участвуют. */
  similar: number[];
  /** Позиции без единого предложения в выбранных регионах (точных). */
  missing: number[];
  /** Поставщиков было больше MAX_SUPPLIERS — перебор по самым полезным. */
  truncated: boolean;
}

export interface BasketOpts {
  tripCost: number;
  /** Регион запроса (данные: «МСК», «СПб»…). null — неизвестен, фильтра нет. */
  region: string | null;
  allRegions?: boolean;
  /** Сегодня, 'YYYY-MM-DD' (для пометки старых цен). */
  today: string;
}

/** «24 м3» → 24, «3 000 шт» → 3000, «1,5 т» → 1.5. Нет числа (или 0) — 1 и пометка. */
export function parseQty(text: string | null | undefined): { qty: number; assumed: boolean } {
  const m = String(text ?? '').replace(/[\u00a0\u202f]/g, ' ').match(/\d+(?:[ ]\d{3})*(?:[.,]\d+)?/);
  if (!m) return { qty: 1, assumed: true };
  const n = Number(m[0].replace(/ /g, '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? { qty: n, assumed: false } : { qty: 1, assumed: true };
}

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/[«»"'().,]/g, ' ').replace(/\s+/g, ' ').trim();
const daysBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;

interface Offer extends Omit<BasketLine, 'pos' | 'name' | 'qty' | 'qtyAssumed' | 'unit' | 'sum'> { }
interface Sup { key: string; supplier: string; inn: string | null; region: string | null; sameRegion: boolean; contact: SupContact | null; offers: Map<number, Offer> }

/** Предложения по поставщикам: ключ — ИНН (или имя) + регион. По позиции у поставщика — самая свежая цена. */
function collectSuppliers(positions: SupPosition[], o: BasketOpts): Map<string, Sup> {
  const filter = !o.allRegions && !!o.region;
  const sups = new Map<string, Sup>();
  const put = (pos: number, s: { supplier: string; inn: string | null; region: string | null; sameRegion: boolean; contact: SupContact | null }, offer: Offer) => {
    if (filter && !s.sameRegion) return;
    const key = `${s.inn || norm(s.supplier)}|${s.region ?? ''}`;
    let sup = sups.get(key);
    if (!sup) sups.set(key, sup = { key, supplier: s.supplier, inn: s.inn, region: s.region, sameRegion: s.sameRegion, contact: s.contact, offers: new Map() });
    if (!sup.contact && s.contact) sup.contact = s.contact;
    const cur = sup.offers.get(pos);
    const newer = !cur || String(offer.date ?? '') > String(cur.date ?? '')
      || (String(offer.date ?? '') === String(cur.date ?? '') && offer.price < cur.price);
    if (newer) sup.offers.set(pos, offer);
  };
  const stale = (d: string | null) => !d || daysBetween(d, o.today) > STALE_DAYS;
  positions.forEach((p, i) => {
    if (p.match !== 'exact') return;
    for (const r of p.purchases) {
      if (r.lastPrice == null || !(r.lastPrice > 0)) continue;
      put(i, r, { price: r.lastPrice, date: r.lastDate, stale: stale(r.lastDate), source: 'purchase', taskUrl: null, taskId: null, cash: false });
    }
    for (const q of p.quotes) {
      if (!(q.price > 0)) continue;
      put(i, q, { price: q.price, date: q.date, stale: stale(q.date), source: 'quote', taskUrl: q.taskUrl, taskId: q.taskId, cash: q.cash });
    }
  });
  return sups;
}

interface Eval { set: number[]; covered: number; goods: number; total: number; assign: Map<number, number> }

/** Лучше: больше закрытых → дешевле → меньше поставщиков. */
const better = (a: Eval, b: Eval) => b.covered - a.covered || a.total - b.total || a.set.length - b.set.length;

export function buildBasket(positions: SupPosition[], o: BasketOpts): BasketResult {
  const tripCost = Number.isFinite(o.tripCost) && o.tripCost >= 0 ? o.tripCost : DEFAULT_TRIP_COST;
  const qtys = positions.map(p => parseQty(p.qtyText));
  const all = [...collectSuppliers(positions, o).values()];
  const posIdx = positions.map((_, i) => i);
  const coverableSet = new Set(all.flatMap(s => [...s.offers.keys()]));
  const coverable = posIdx.filter(i => coverableSet.has(i));
  const similar = posIdx.filter(i => positions[i].match === 'similar');
  const missing = posIdx.filter(i => !coverableSet.has(i));

  // Самые полезные поставщики: больше позиций, потом дешевле в сумме (относительно минимальной цены позиции).
  const minPrice = new Map<number, number>();
  for (const s of all) for (const [i, of] of s.offers) minPrice.set(i, Math.min(minPrice.get(i) ?? Infinity, of.price));
  const rank = (s: Sup) => [...s.offers].reduce((a, [i, of]) => a + of.price / (minPrice.get(i) || 1), 0) / (s.offers.size || 1);
  all.sort((a, b) => b.offers.size - a.offers.size || rank(a) - rank(b) || a.supplier.localeCompare(b.supplier, 'ru'));
  const truncated = all.length > MAX_SUPPLIERS;
  const sups = all.slice(0, MAX_SUPPLIERS);

  // Матрица цен: cost[s][k] — цена×кол-во позиции coverable[k] у поставщика s (Infinity — нет).
  const cost = sups.map(s => coverable.map(i => { const of = s.offers.get(i); return of ? of.price * qtys[i].qty : Infinity; }));
  const evals: Eval[] = [];
  const evaluate = (set: number[]) => {
    const assign = new Map<number, number>();
    let goods = 0;
    const used = new Set<number>();
    for (let k = 0; k < coverable.length; k++) {
      let bestS = -1, bestC = Infinity;
      for (const s of set) if (cost[s][k] < bestC) { bestC = cost[s][k]; bestS = s; }
      if (bestS < 0) continue;
      assign.set(coverable[k], bestS);
      goods += bestC;
      used.add(bestS);
    }
    if (used.size !== set.length) return; // кто-то лишний — тот же расклад без него дешевле
    evals.push({ set: [...set], covered: assign.size, goods, total: goods + tripCost * set.length, assign });
  };
  const n = sups.length;
  const rec = (start: number, set: number[]) => {
    if (set.length) evaluate(set);
    if (set.length === MAX_SET) return;
    for (let s = start; s < n; s++) { set.push(s); rec(s + 1, set); set.pop(); }
  };
  rec(0, []);

  const sameSet = (a: Eval, b: Eval) => a.set.length === b.set.length && a.set.every(x => b.set.includes(x));
  const sorted = evals.sort(better);
  const chosen: { e: Eval; kind: BasketVariantKind; label: string }[] = [];
  const best = sorted[0];
  const singles = sorted.filter(e => e.set.length === 1);
  const single = singles[0];
  if (best) {
    chosen.push({ e: best, kind: 'best', label: 'Лучший' });
    if (single && !sameSet(single, best)) {
      chosen.push({ e: single, kind: 'single', label: single.covered === coverable.length ? 'Всё у одного' : 'Больше всех у одного' });
    }
    // Сборка: самая дешёвая по товарам (без заездов) среди наборов из 2+, если она дешевле показанных по товарам
    // или закрывает больше — «4 в другом месте сильно дешевле, 5-ю — в третьем».
    const assembly = sorted
      .filter(e => e.set.length > 1 && !chosen.some(c => sameSet(c.e, e)))
      .filter(e => e.covered >= best.covered)
      .sort((a, b) => a.goods - b.goods || a.total - b.total)[0];
    if (assembly && chosen.every(c => assembly.goods < c.e.goods - 0.5)) {
      chosen.push({ e: assembly, kind: 'assembly', label: `Сборка из ${assembly.set.length}` });
    }
    // Запасной: другой поставщик, у которого тоже всё (или столько же) — «все 5 есть и там и там».
    const alt = singles.find(e => !chosen.some(c => sameSet(c.e, e)) && single && e.covered === single.covered);
    if (alt && chosen.length < 4) chosen.push({ e: alt, kind: 'alt', label: 'Другой поставщик' });
  }

  const ref = chosen.find(c => c.kind === 'single')?.e ?? (best && best.set.length === 1 ? best : undefined);
  const variants: BasketVariant[] = chosen.map(({ e, kind, label }) => {
    const suppliers: BasketSupplier[] = e.set.map(si => {
      const s = sups[si];
      const lines: BasketLine[] = [...e.assign].filter(([, x]) => x === si).map(([pos]) => {
        const of = s.offers.get(pos)!;
        const q = qtys[pos];
        const unit = positions[pos].products[0]?.unit ?? null;
        return { pos, name: positions[pos].name, qty: q.qty, qtyAssumed: q.assumed, unit, ...of, sum: of.price * q.qty };
      }).sort((a, b) => a.pos - b.pos);
      const goods = lines.reduce((a, l) => a + l.sum, 0);
      return { key: s.key, supplier: s.supplier, inn: s.inn, region: s.region, sameRegion: s.sameRegion, contact: s.contact, lines, goods, trip: tripCost, total: goods + tripCost };
    }).sort((a, b) => b.lines.length - a.lines.length || b.goods - a.goods);
    return {
      key: `${kind}:${e.set.map(i => sups[i].key).sort().join(',')}`,
      kind, label, alsoSingle: kind === 'best' && e.set.length === 1,
      suppliers, goods: e.goods, trips: tripCost * e.set.length, total: e.total, covered: e.covered,
      uncovered: posIdx.filter(i => !e.assign.has(i)),
      savingVsSingle: ref && ref !== e && ref.covered === e.covered ? ref.total - e.total : null,
      anyStale: suppliers.some(s => s.lines.some(l => l.stale)),
    };
  });
  return { variants, tripCost, positions: positions.length, coverable: coverable.length, similar, missing, truncated };
}

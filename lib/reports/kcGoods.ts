// «Товары КЦ в сделке» (задача владельца 09.12, миграция 325): есть ли среди позиций сделки товар
// её КЦ-категории. Категория КЦ (sa.deals.product_group_id → sa.product_groups) и группа позиции
// (products[].head_group_id → sa.head_groups) — разные справочники, мост — таблица kc_goods_map
// (правится на /kc-goods-map).
//
// Файл ЧИСТЫЙ (без БД): его читают и роут разбивки (отметка у каждой сделки), и клиент (подписи), и
// тест (scripts/assert-kc-goods.ts). ТО ЖЕ правило в SQL — kcGoodsMatchSql ниже (метрика отчёта);
// меняешь одно — меняй и другое, тест сверяет их описания на одних и тех же случаях.

/** Строка соответствия kc_goods_map. */
export interface KcGoodsMapRow {
  productGroupId: string;
  headGroupId: string;
  /** Части названия позиции через «|», без учёта регистра, подстрокой. null — любая позиция группы. */
  namePattern: string | null;
}

/** Позиция sa.deals.products (только нужные поля). */
export interface KcProductLine {
  name?: string | null;
  head_group_id?: string | number | null;
  head_group_name?: string | null;
  sum?: string | number | null;
  price?: string | number | null;
  quantity?: string | number | null;
}

export type KcGoodsStatus =
  | 'match'        // есть товар КЦ-категории
  | 'mismatch'     // товары есть, но ни одной позиции категории
  | 'no_products'  // список товаров пуст — не расхождение, считается отдельно
  | 'no_category'; // у сделки нет КЦ-категории (товары есть) — в метрике это «нет»

export interface KcGoodsMark {
  status: KcGoodsStatus;
  /** Позиций категории и их сумма (для «есть · 2 позиции, 312 тыс.»). */
  matchedCount: number;
  matchedSum: number;
  /** Группы позиций сделки, когда совпадения нет («нет · в сделке: Песок, Перевозка»). */
  otherGroups: string[];
  /** У категории нет ни одной строки соответствия — подсказка «настройте соответствие». */
  categoryUnmapped: boolean;
}

/** Ключевые слова name_pattern: «а|б | в» → ['а','б','в'] (нижний регистр, без пустых). */
export function patternKeywords(pattern: string | null | undefined): string[] {
  if (!pattern) return [];
  return pattern.split('|').map(s => s.trim().toLowerCase()).filter(Boolean);
}

/** Подходит ли название позиции под уточнение (пустое уточнение — подходит любое). */
export function nameMatchesPattern(name: string | null | undefined, pattern: string | null | undefined): boolean {
  const kws = patternKeywords(pattern);
  if (kws.length === 0) return true;
  const n = (name ?? '').toLowerCase();
  return kws.some(k => n.includes(k));
}

function num(v: unknown): number {
  if (v === null || v === undefined || v === '') return 0;
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

/** Индекс соответствий: категория → (группа → список уточнений; null в списке = без уточнения). */
export type KcGoodsIndex = Map<string, Map<string, (string | null)[]>>;

export function buildKcGoodsIndex(rows: readonly KcGoodsMapRow[]): KcGoodsIndex {
  const idx: KcGoodsIndex = new Map();
  for (const r of rows) {
    const pg = String(r.productGroupId);
    const hg = String(r.headGroupId);
    let byHg = idx.get(pg);
    if (!byHg) idx.set(pg, (byHg = new Map()));
    const list = byHg.get(hg) ?? [];
    list.push(r.namePattern && r.namePattern.trim() ? r.namePattern : null);
    byHg.set(hg, list);
  }
  return idx;
}

/** Позиция — товар КЦ-категории `productGroupId`? */
export function lineMatchesCategory(idx: KcGoodsIndex, productGroupId: string, line: KcProductLine): boolean {
  if (line.head_group_id === null || line.head_group_id === undefined || line.head_group_id === '') return false;
  const patterns = idx.get(productGroupId)?.get(String(line.head_group_id));
  if (!patterns) return false;
  return patterns.some(p => nameMatchesPattern(line.name, p));
}

/** Отметка сделки. `products` — как в sa.deals.products (не массив = пусто). */
export function classifyKcGoods(
  idx: KcGoodsIndex,
  productGroupId: string | number | null | undefined,
  products: unknown,
): KcGoodsMark {
  const lines: KcProductLine[] = Array.isArray(products)
    ? products.filter((p): p is KcProductLine => !!p && typeof p === 'object')
    : [];
  const pg = productGroupId === null || productGroupId === undefined ? null : String(productGroupId);
  const categoryUnmapped = pg !== null && !idx.has(pg);
  const base = { matchedCount: 0, matchedSum: 0, otherGroups: [] as string[], categoryUnmapped };
  // «Товаров нет» — ровно как знаменатель метрики: пустой массив products.
  if (lines.length === 0) return { ...base, status: 'no_products' };

  let matchedCount = 0;
  let matchedSum = 0;
  if (pg !== null) {
    for (const l of lines) {
      if (!lineMatchesCategory(idx, pg, l)) continue;
      matchedCount++;
      matchedSum += l.sum !== undefined && l.sum !== null && l.sum !== '' ? num(l.sum) : num(l.price) * num(l.quantity);
    }
  }
  if (matchedCount > 0) return { ...base, status: 'match', matchedCount, matchedSum };

  const otherGroups = [...new Set(lines.map(l => (l.head_group_name ?? '').trim() || 'без группы'))];
  return { ...base, status: pg === null ? 'no_category' : 'mismatch', otherGroups };
}

// ── SQL того же правила (метрика отчёта, lib/metrics/sqlGen.ts → виртуальное поле _kc_goods_match) ──
// Подстрока, а не регэксп: lower(name) содержит одну из частей name_pattern — как nameMatchesPattern.
// Сравнение группы — текстом (без ::bigint: каст мог бы упасть на мусорном id раньше проверки).
// Таблица — public.kc_goods_map (та же БД monolitika, что sa.*; с 03.11).
export function kcGoodsMatchSql(dealAlias: string): string {
  const a = dealAlias;
  return `EXISTS (
      SELECT 1
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${a}.products) = 'array' THEN ${a}.products ELSE '[]'::jsonb END) _kp
        JOIN public.kc_goods_map _km
          ON _km.product_group_id = ${a}.product_group_id
         AND _km.head_group_id::text = (_kp->>'head_group_id')
       WHERE _km.name_pattern IS NULL OR btrim(_km.name_pattern) = ''
          OR EXISTS (
            SELECT 1 FROM unnest(string_to_array(lower(_km.name_pattern), '|')) _kw
             WHERE btrim(_kw) <> '' AND strpos(lower(COALESCE(_kp->>'name', '')), btrim(_kw)) > 0)
    )`;
}

// ── Метрики каталога (миграция 325) ──────────────────────────────────────────
export const KC_GOODS_PCT_IDS = ['primary_kc_goods_pct', 'repeat_kc_goods_pct', 'kc_goods_pct'] as const;

/** Для ячейки «X из Y · %» и подписи «N без товаров»: id служебных счётчиков видимой метрики. */
export function kcGoodsParts(metricId: string): { match: string; base: string; empty: string } | null {
  if (!(KC_GOODS_PCT_IDS as readonly string[]).includes(metricId)) return null;
  const p = metricId.replace(/kc_goods_pct$/, '');
  return { match: `${p}kc_goods_match_count`, base: `${p}kc_goods_base_count`, empty: `${p}kc_goods_empty_count` };
}

export function isKcGoodsMetric(metricId: string | null | undefined): boolean {
  return !!metricId && /(^|_)kc_goods_/.test(metricId);
}

/** Разбивка по ячейке «Товары КЦ в сделке» — ВСЕ сделки охвата (с товарами и без), а не только
 *  числитель: иначе фильтр «только несовпадения» показывал бы пустоту. id — счётчик сделок той же
 *  воронки ПО ДАТЕ СОЗДАНИЯ (тот же created_at, что у счётчиков «Товары КЦ»). С 17.12 «Кол-во сделок
 *  (повт./все)» считают «взято в работу» (с возвратами, sqlGen.ts: _taken_at) — для охвата КЦ берём
 *  служебные счётчики по созданию (миграция 330). */
export function kcGoodsDrillBaseMetricId(metricId: string): string | null {
  if (!isKcGoodsMetric(metricId)) return null;
  if (metricId.startsWith('primary_')) return 'primary_deals_count';
  if (metricId.startsWith('repeat_')) return 'repeat_deals_created_count';
  return 'deals_created_count';
}

/** «312 тыс.» / «1,2 млн» / «850 ₽» — коротко для чипа. */
export function shortMoney(v: number): string {
  const a = Math.abs(v);
  // Мусорные суммы позиций бывают на миллиарды (видели 111 млрд «утеплителя») — коротко, без поломки вёрстки.
  if (a >= 1_000_000_000) return `${Math.round(v / 1_000_000_000).toLocaleString('ru-RU')} млрд`;
  if (a >= 1_000_000) return `${(v / 1_000_000).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} млн`;
  if (a >= 1_000) return `${Math.round(v / 1_000).toLocaleString('ru-RU')} тыс.`;
  return `${Math.round(v).toLocaleString('ru-RU')} ₽`;
}

/** «2 позиции» */
export function positionsWord(n: number): string {
  const m10 = n % 10, m100 = n % 100;
  const w = m10 === 1 && m100 !== 11 ? 'позиция'
    : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? 'позиции' : 'позиций';
  return `${n} ${w}`;
}

// Автоподстановки формы «Ответить на запрос» (правка владельца 17.12 после первой попытки на проде, задача 188814:
// «форма заставляет делать руками то, что можно подставить самой»). Чистые функции без сети — их зовут и сервер
// (open.ts: номенклатура и единица при открытии), и форма (поставщик из «Из базы»). Тесты — __tests__/assert-answer.ts.
//
//   • номенклатура: позиция запроса → поиск по справочнику сервиса ответов. Подставляется САМА только при точном
//     совпадении: PRODUCT_ID товара сделки = bitrix_id или полное совпадение нормализованного названия. Похожие — только
//     список вариантов, поле пустое, логист выбирает сам (правка владельца 17.12 после задачи 188861: «ПБ 42 15 8»
//     подставилось как «ПБ 82 15 8» и заменило 6 строк сделки);
//   • единица: из позиции запроса (650,88 м3 → «м3»), иначе measure номенклатуры, — приведённая к справочнику единиц;
//   • поставщик «Из базы» → справочник производств: по ИНН, иначе по нормализованному названию (без ООО/ИНН/кавычек).
import type { AnswerNomenclature, AnswerProduction } from './contract';

/** Нормализация названия товара: регистр, ё, латинская x в размерах → кириллическая х (в справочнике — «400х250х600»),
 *  «мм», знаки → пробелы. */
export function normGoods(s: string | null | undefined): string {
  return String(s ?? '').toLowerCase().replace(/ё/g, 'е')
    .replace(/(\d)\s*[x×*]\s*(?=\d)/g, '$1х')
    .replace(/(\d),(?=\d)/g, '$1.')
    .replace(/[«»"'`()[\],;:]/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

/** Запрос в поиск справочника: латинская x между цифрами → кириллическая (иначе сервис уходит в нечёткий поиск). */
export function searchQueryOf(name: string): string {
  return name.replace(/(\d)\s*[xX×*]\s*(?=\d)/g, '$1х').replace(/\s+/g, ' ').trim().slice(0, 120);
}

const tokens = (s: string) => new Set(normGoods(s).split(' ').filter(t => t && t !== 'мм'));

/** Числа названия (размеры, марки): «ПБ 42 15 8» → 42, 15, 8; «400х250х600» → 400, 250, 600. */
const numbersOf = (s: string): string[] => normGoods(s).match(/\d+(?:\.\d+)?/g) ?? [];

/** Похожесть 0..1 — только для порядка вариантов, НЕ для подстановки. Доля общих слов (Жаккар); любое число запроса,
 *  которого нет у кандидата (другой размер/марка), режет похожесть втрое: ПБ 42 15 8 и ПБ 82 15 8 — разные товары. */
export function goodsSimilarity(source: string, candidate: string): number {
  const a = tokens(source), b = tokens(candidate);
  if (!a.size || !b.size) return 0;
  if (sameGoods(source, candidate)) return 1;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  let score = inter / (a.size + b.size - inter);
  const cn = numbersOf(candidate);
  if (numbersOf(source).some(n => !cn.includes(n))) score *= 0.3;
  const grade = (s: string) => /\d-?й сорт|сорт 2|2 сорт/.test(normGoods(s));
  if (grade(candidate) && !grade(source)) score -= 0.15;
  return Math.max(0, Math.min(1, score));
}

/** Тот же товар по названию: полное совпадение после нормализации (регистр, ё, x/х в размерах, «мм», знаки). */
export function sameGoods(a: string | null | undefined, b: string | null | undefined): boolean {
  const k = (s: string | null | undefined) => normGoods(s).replace(/(^| )мм( |$)/g, ' ').replace(/\s+/g, ' ').trim();
  return !!k(a) && k(a) === k(b);
}

export interface NomenclaturePick {
  /** Подставить: только точное совпадение. null — логист выбирает сам из alternatives. */
  pick: AnswerNomenclature | null;
  by: 'product_id' | 'name' | null;
  /** Похожие (для списка под пустым полем), по убыванию похожести. */
  alternatives: AnswerNomenclature[];
}

/** Номенклатура для позиции запроса: точное совпадение (ID товара сделки или название) — подставляется; иначе варианты. */
export function pickNomenclature(sourceName: string, candidates: AnswerNomenclature[], productId: number | null = null): NomenclaturePick {
  const list = candidates.filter(c => c.name);
  if (productId) {
    const byId = list.find(c => Number(c.bitrix_id) === productId);
    if (byId) return { pick: byId, by: 'product_id', alternatives: [] };
  }
  const exact = list.filter(c => sameGoods(sourceName, c.name));
  const ids = new Set(exact.map(c => c.bitrix_id ?? c.name));
  if (exact.length && ids.size === 1) return { pick: exact[0], by: 'name', alternatives: [] };
  const alternatives = list.map(c => ({ c, s: goodsSimilarity(sourceName, c.name) }))
    .filter(x => x.s >= 0.15).sort((x, y) => y.s - x.s).slice(0, 5).map(x => x.c);
  return { pick: null, by: null, alternatives };
}

/** Сырые позиции поиска: у сервиса ДВЕ формы ответа. Обычная — { bitrix_id, name, category, measure }; нечёткая (TF-IDF,
 *  длинные запросы, латинская x в размерах) — { bitrixId, value, label, measure, category }. До 17.12 вторую мы не понимали —
 *  поиск по полному названию позиции давал «ничего не нашлось» (прод, задача 188814). */
export type RawNom = { bitrix_id?: unknown; bitrixId?: unknown; name?: unknown; value?: unknown; label?: unknown; category?: unknown; measure?: unknown };
export function nomenclatureOf(x: RawNom): AnswerNomenclature {
  const id = x.bitrix_id ?? x.bitrixId;
  const str = (v: unknown) => (v == null ? null : String(v).trim() || null);
  return { bitrix_id: str(id), name: str(x.name) ?? str(x.label) ?? str(x.value) ?? '', category: str(x.category), measure: str(x.measure) };
}

// ── единицы ─────────────────────────────────────────────────────────────────

const UNIT_ALIASES: Record<string, string[]> = {
  'м3': ['м3', 'м³', 'куб', 'кубм', 'м.куб', 'мкуб', 'куб.м', 'кубометр'],
  'м2': ['м2', 'м²', 'кв.м', 'квм', 'м.кв'],
  'шт': ['шт', 'шт.', 'штук', 'штука'],
  'тн': ['тн', 'т', 'тонн', 'тонна', 'т.'],
  'пог. м': ['пог. м', 'пог.м', 'пм', 'п.м', 'п/м', 'м.п', 'мп'],
  'м': ['м', 'метр'],
  'кг': ['кг'],
  'упак': ['упак', 'уп', 'уп.', 'упаковка'],
  'рул': ['рул', 'рулон'],
  'лист': ['лист', 'л.', 'лст'],
  'мешок': ['мешок', 'меш', 'мешков'],
  'поддон': ['поддон', 'под'],
  'рейс': ['рейс'],
  'литр': ['литр', 'л'],
};
const unitKey = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, '').replace(/\.$/, '');

/** Единица из запроса/номенклатуры → значение из справочника единиц сервиса ответов. null — не нашлась. */
export function normalizeUnit(raw: string | null | undefined, units: string[]): string | null {
  const k = unitKey(String(raw ?? ''));
  if (!k) return null;
  const exact = units.find(u => unitKey(u) === k);
  if (exact) return exact;
  for (const [canon, aliases] of Object.entries(UNIT_ALIASES)) {
    if (aliases.some(a => unitKey(a) === k)) {
      const hit = units.find(u => unitKey(u) === unitKey(canon));
      if (hit) return hit;
    }
  }
  return null;
}

// ── поставщики ──────────────────────────────────────────────────────────────

// \b в JS-регэкспах кириллицу не видит — формы собственности убираем по словам.
const LEGAL = new Set(['ооо', 'оао', 'зао', 'пао', 'ао', 'ип', 'тд', 'тк', 'гк', 'нпо', 'llc', 'ltd']);
/** «Куби Блок Егорьевский, ООО ИНН 3328019713» → «куби блок егорьевский». */
export function normSupplier(s: string | null | undefined): string {
  return String(s ?? '').toLowerCase().replace(/ё/g, 'е')
    .replace(/инн\s*\d{10,12}/g, ' ')
    .replace(/[«»"'`(),.;:/\\-]/g, ' ')
    .split(/\s+/).filter(t => t && !LEGAL.has(t)).join(' ');
}
export const innOf = (s: string | null | undefined): string | null => /(?:^|\D)(\d{10}|\d{12})(?:\D|$)/.exec(String(s ?? ''))?.[1] ?? null;

export interface SupplierMatch {
  /** Найденное производство справочника — подставить. */
  production: string | null;
  /** Не нашлось однозначно — с чем открыть поиск по производствам. */
  query: string;
}

/** Поставщик из базы закупок → производство справочника сервиса ответов. */
export function matchProduction(supplier: string, inn: string | null, productions: AnswerProduction[]): SupplierMatch {
  const i = inn || innOf(supplier);
  if (i) {
    const byInn = productions.filter(p => p.inn && p.inn.trim() === i);
    if (byInn.length === 1) return { production: byInn[0].production, query: byInn[0].production };
  }
  const n = normSupplier(supplier);
  const exact = productions.filter(p => normSupplier(p.production) === n);
  if (exact.length === 1) return { production: exact[0].production, query: exact[0].production };
  // Все слова одного — в другом («Исткульт» ⊂ «Исткульт Виктор»): берём, только если такой один.
  const st = new Set(n.split(' ').filter(t => t.length > 1));
  const contained = productions.filter(p => {
    const pt = normSupplier(p.production).split(' ').filter(t => t.length > 1);
    if (!pt.length || !st.size) return false;
    return pt.every(t => st.has(t)) || [...st].every(t => pt.includes(t));
  });
  if (contained.length === 1) return { production: contained[0].production, query: contained[0].production };
  // Поиск открываем по первому слову, которое встречается в справочнике (покажет все «Исткульт, …»), иначе — по названию.
  const word = [...st].find(t => t.length > 2 && productions.some(p => normSupplier(p.production).split(' ').includes(t)));
  return { production: null, query: word ?? n };
}

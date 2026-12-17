// Автоподстановки формы «Ответить на запрос» (правка владельца 17.12 после первой попытки на проде, задача 188814:
// «форма заставляет делать руками то, что можно подставить самой»). Чистые функции без сети — их зовут и сервер
// (open.ts: номенклатура и единица при открытии), и форма (поставщик из «Из базы»). Тесты — __tests__/assert-answer.ts.
//
//   • номенклатура: позиция запроса → поиск по справочнику сервиса ответов → лучший кандидат по совпадению слов.
//     PRODUCT_ID товара сделки = bitrix_id кандидата — главнее всего. Один уверенный — «sure», иначе лучший + «проверьте»;
//   • единица: из позиции запроса (650,88 м3 → «м3»), иначе measure номенклатуры, — приведённая к справочнику единиц;
//   • поставщик «Из базы» → справочник производств: по ИНН, иначе по нормализованному названию (без ООО/ИНН/кавычек).
import type { AnswerNomenclature, AnswerProduction } from './contract';

/** Нормализация названия товара: регистр, ё, латинская x в размерах → кириллическая х (в справочнике — «400х250х600»),
 *  «мм», знаки → пробелы. */
export function normGoods(s: string | null | undefined): string {
  return String(s ?? '').toLowerCase().replace(/ё/g, 'е')
    .replace(/(\d)\s*[x×*]\s*(?=\d)/g, '$1х')
    .replace(/[«»"'`()[\],;:]/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

/** Запрос в поиск справочника: латинская x между цифрами → кириллическая (иначе сервис уходит в нечёткий поиск). */
export function searchQueryOf(name: string): string {
  return name.replace(/(\d)\s*[xX×*]\s*(?=\d)/g, '$1х').replace(/\s+/g, ' ').trim().slice(0, 120);
}

const tokens = (s: string) => new Set(normGoods(s).split(' ').filter(t => t && t !== 'мм'));

/** Похожесть 0..1: доля общих слов (Жаккар) с поправками — «2-й сорт», которого нет в запросе, штрафуется. */
export function goodsSimilarity(source: string, candidate: string): number {
  const a = tokens(source), b = tokens(candidate);
  if (!a.size || !b.size) return 0;
  if (normGoods(source).replace(/ мм\b/g, '') === normGoods(candidate).replace(/ мм\b/g, '')) return 1;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  let score = inter / (a.size + b.size - inter);
  const grade = (s: string) => /\d-?й сорт|сорт 2|2 сорт/.test(normGoods(s));
  if (grade(candidate) && !grade(source)) score -= 0.15;
  return Math.max(0, Math.min(1, score));
}

export interface NomenclaturePick {
  pick: AnswerNomenclature;
  /** sure — подставить молча; check — подставить и показать «проверьте». */
  confidence: 'sure' | 'check';
  score: number;
  alternatives: AnswerNomenclature[];
}

/** Лучший кандидат для позиции запроса. null — ничего похожего (поле остаётся пустым и подсвечено). */
export function pickNomenclature(sourceName: string, candidates: AnswerNomenclature[], productId: number | null = null): NomenclaturePick | null {
  const list = candidates.filter(c => c.name);
  if (!list.length) return null;
  if (productId) {
    const byId = list.find(c => Number(c.bitrix_id) === productId);
    if (byId) return { pick: byId, confidence: 'sure', score: 1, alternatives: [] };
  }
  const scored = list.map(c => ({ c, s: goodsSimilarity(sourceName, c.name) })).sort((x, y) => y.s - x.s);
  const [best, second] = scored;
  if (best.s < 0.5) return null;
  const gap = best.s - (second?.s ?? 0);
  const sure = best.s === 1 || (best.s >= 0.85 && gap >= 0.15);
  return {
    pick: best.c, confidence: sure ? 'sure' : 'check', score: Math.round(best.s * 100) / 100,
    alternatives: sure ? [] : scored.slice(1, 4).filter(x => x.s >= 0.4).map(x => x.c),
  };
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

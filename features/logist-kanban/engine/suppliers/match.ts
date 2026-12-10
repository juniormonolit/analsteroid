// Сопоставление позиций запроса с номенклатурой закупок Базы поставщиков — чистые функции без сети и БД
// (проверки — __tests__/assert-match.ts на вымышленной номенклатуре).
//
// Правило (владелец 10.12):
//   1) нормализованное имя совпало с именем товара 1С → exact («покупали»);
//   2) иначе до 5 похожих → similar («похожие»): триграммы как у pg_trgm (слово в пробелах) — доля триграмм позиции,
//      нашедшихся в имени товара (позиция короче имени 1С: «Газобетон D500» внутри «Газобетон D500 600х300х200 Бонолит»),
//      плюс общая похожесть; при равенстве — чаще закупаемый;
//   3) позиции не из 1С («штуцер хуюцер 10 шт») идут тем же путём: хвост количества срезается, похожие находятся
//      по словам, которые есть в номенклатуре.
// pg_trgm на проде не гарантирован — поэтому индекс в памяти процесса (26 тыс. имён — ~1 млн триграмм, доли секунды).

/** Латиница, похожая на кириллицу (и d → д: марка газобетона «D500»/«Д500»), — в кириллицу: в 1С и Битриксе вперемешку. */
const HOMO: Record<string, string> = { a: 'а', b: 'в', c: 'с', d: 'д', e: 'е', h: 'н', k: 'к', m: 'м', o: 'о', p: 'р', t: 'т', x: 'х', y: 'у' };

/** Нормализованное имя: регистр, ё, латинские двойники, размеры «600 x 300 × 200» → «600х300х200», «1,5» → «1.5»,
 *  знаки препинания — пробелы. Одинаково для номенклатуры и позиций запроса. */
export function normName(s: string): string {
  let t = String(s ?? '').toLowerCase().replace(/ё/g, 'е');
  t = t.replace(/[a-z]/g, ch => HOMO[ch] ?? ch);
  t = t.replace(/(\d)\s*[хx×*]\s*(?=\d)/g, '$1х');
  t = t.replace(/(\d),(?=\d)/g, '$1.');
  t = t.replace(/[^0-9a-zа-я.х/]+/g, ' ').replace(/(^|\s)\.+|\.+(?=\s|$)/g, ' ');
  return t.replace(/\s+/g, ' ').trim();
}

const QTY_TAIL = /[\s,;:–—-]*(?:\d[\d\s]*(?:[.,]\d+)?)\s*(?:шт|штук[аи]?|м3|м³|м2|м²|куб(?:ов|а)?|кг|т|тонн[аы]?|м|п\.?\s*м|пм|мп|л|рул|уп|упак|меш(?:ков|ка)?|пал|поддон(?:ов|а)?|компл|кмп)\.?\s*$/i;

/** «штуцер хуюцер 10 шт» → «штуцер хуюцер»; «Газобетон D500 — 24 м3» → «Газобетон D500». Хвост — только количество. */
export function stripQty(name: string): string {
  let t = String(name ?? '').trim();
  for (let i = 0; i < 2; i++) {
    const n = t.replace(QTY_TAIL, '').trim();
    if (!n || n === t) break;
    t = n;
  }
  return t;
}

function grams(norm: string): Set<string> {
  const out = new Set<string>();
  for (const w of norm.split(' ')) {
    if (!w) continue;
    const p = `  ${w} `;
    for (let i = 0; i + 3 <= p.length; i++) out.add(p.slice(i, i + 3));
  }
  return out;
}

export interface IndexInput {
  id: number;
  name: string;
  unit?: string | null;
  /** Вес для равенства похожести: чем чаще закупали/котировали — тем выше. */
  weight?: number;
}

export interface SupIndex {
  items: (IndexInput & { norm: string; size: number })[];
  byNorm: Map<string, number[]>;
  posting: Map<string, number[]>;
}

export function buildIndex(list: IndexInput[]): SupIndex {
  const items: SupIndex['items'] = [];
  const byNorm = new Map<string, number[]>();
  const posting = new Map<string, number[]>();
  for (const it of list) {
    const norm = normName(it.name);
    if (!norm) continue;
    const g = grams(norm);
    const k = items.length;
    items.push({ ...it, norm, size: g.size });
    const ex = byNorm.get(norm);
    if (ex) ex.push(k); else byNorm.set(norm, [k]);
    for (const x of g) {
      const p = posting.get(x);
      if (p) p.push(k); else posting.set(x, [k]);
    }
  }
  return { items, byNorm, posting };
}

export interface MatchHit { id: number; name: string; unit: string | null; score: number }
export interface MatchResult { kind: 'exact' | 'similar' | 'none'; hits: MatchHit[] }

const MIN_SCORE = 0.38;
const MIN_COVER = 0.4;

/** Похожие: доля триграмм позиции в имени (главное) + общая похожесть (Жаккар). Ничего достойного — пусто. */
export function similar(index: SupIndex, query: string, limit = 5): MatchHit[] {
  const q = grams(normName(query));
  if (q.size < 3) return [];
  const shared = new Map<number, number>();
  for (const x of q) {
    const p = index.posting.get(x);
    if (!p) continue;
    for (const k of p) shared.set(k, (shared.get(k) ?? 0) + 1);
  }
  const scored: { k: number; score: number }[] = [];
  for (const [k, inter] of shared) {
    const cover = inter / q.size;
    if (cover < MIN_COVER) continue;
    const jac = inter / (q.size + index.items[k].size - inter);
    const score = 0.65 * cover + 0.35 * jac;
    if (score >= MIN_SCORE) scored.push({ k, score });
  }
  scored.sort((a, b) => b.score - a.score || (index.items[b.k].weight ?? 0) - (index.items[a.k].weight ?? 0) || a.k - b.k);
  const out: MatchHit[] = [];
  const seen = new Set<string>();
  for (const s of scored) {
    const it = index.items[s.k];
    if (seen.has(it.norm)) continue;
    seen.add(it.norm);
    out.push({ id: it.id, name: it.name, unit: it.unit ?? null, score: Math.round(s.score * 100) / 100 });
    if (out.length >= limit) break;
  }
  return out;
}

/** Позиция запроса → товары номенклатуры: точное имя (как есть или без хвоста количества), иначе до `limit` похожих. */
export function matchPosition(index: SupIndex, name: string, limit = 5): MatchResult {
  const variants = [...new Set([normName(name), normName(stripQty(name))])].filter(Boolean);
  for (const v of variants) {
    const ks = index.byNorm.get(v);
    if (ks?.length) return { kind: 'exact', hits: ks.map(k => ({ id: index.items[k].id, name: index.items[k].name, unit: index.items[k].unit ?? null, score: 1 })) };
  }
  const hits = similar(index, stripQty(name), limit);
  return hits.length ? { kind: 'similar', hits } : { kind: 'none', hits: [] };
}

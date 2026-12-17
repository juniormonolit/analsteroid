// Цена менеджера для формы «Ответить на запрос» — один в один с файлом коллег src/utils/managerPrice.js (получен 17.12,
// сверен построчно; расхождения и их тесты — __tests__/assert-answer.ts, блок «сверка с managerPrice.js»).
// Чистые функции без сети: их зовут и форма (живой пересчёт), и сервер.
//
//   множитель = 1 / (2 − коэффициент)       коэффициент 1,30 = маржа 30 % (не наценка): 1000 / 0,7 = 1428,57
//   цена менеджера = (закупочная × множитель).toFixed(2)
//
// Уровни: production (поставщик, точное имя) → category (price_list_bd + категория) → priceList (peice_list_bd — опечатка
// в поле настоящая; effective_* ?? обычные) → region (по СПБ/МСК/КРД; не нашёлся — ПЕРВАЯ строка того же payment_type).
// На каждом уровне берётся первая подходящая строка; nal и unnal наследуются ПОЛЕ ЗА ПОЛЕМ: коэффициент 1 или пусто —
// «не задано», идём ниже; < 1 — настоящее значение. Не задано нигде — множитель 1. payment_type — как ЗАКУПАЕМ
// (Нал → cash, иначе nonCash); nal/unnal — как ПРОДАЁМ.
// Справочник маржи не загружен (нет ни region, ни priceList) — резервная матрица FALLBACK, коэффициенты НАПРЯМУЮ,
// а в базу ответов marginMultipliers уходит null (сервер коллег тогда считает справочник по той же матрице).
import type { AnswerMargins, PayForm } from './contract';

type Num = string | number | null | undefined;

const toNumber = (v: Num): number => (v === null || v === undefined || v === '' ? NaN : Number(String(v).replace(',', '.')));

/** Коэффициент задан: конечное число ≠ 1 (в т.ч. < 1 — отрицательная маржа). Иначе null. */
export function coefOf(v: Num): number | null {
  const n = toNumber(v);
  return Number.isFinite(n) && n !== 1 ? n : null;
}

/** 1 / (2 − k); k ≥ 2 (знаменатель ≤ 0) или не задан — 1 (у коллег `marginToMultiplier(...) || 1`). */
export function multiplierOf(coef: number | null): number {
  if (coef == null) return 1;
  const den = 2 - coef;
  return den > 0 ? 1 / den : 1;
}

/** СПБ / МСК / КРД по вхождению, как normalizeRegion коллег. */
export function regionKey(v: string | null | undefined): 'СПБ' | 'МСК' | 'КРД' | null {
  const u = String(v ?? '').trim().toUpperCase();
  if (u.includes('СПБ')) return 'СПБ';
  if (u.includes('МСК')) return 'МСК';
  if (u.includes('КРД')) return 'КРД';
  return null;
}

/** Резервная матрица коллег: [как закупаем][регион][как продаём], применяется напрямую. */
const FALLBACK: Record<'cash' | 'nonCash', Record<'СПБ' | 'МСК' | 'КРД', Record<PayForm, number>>> = {
  cash: { 'СПБ': { 'Нал': 1.08, 'Безнал': 1.3 }, 'МСК': { 'Нал': 1.08, 'Безнал': 1.3 }, 'КРД': { 'Нал': 1.08, 'Безнал': 1.3 } },
  nonCash: { 'СПБ': { 'Нал': 1, 'Безнал': 1.11 }, 'МСК': { 'Нал': 0.95, 'Безнал': 1.09 }, 'КРД': { 'Нал': 1, 'Безнал': 1.11 } },
};

export const hasMargins = (m: AnswerMargins | null | undefined): m is AnswerMargins => Boolean(m?.region?.length || m?.priceList?.length);

export interface PriceInput {
  /** Поставщик (production из справочника). */
  production: string | null;
  /** Категория товара (getCategories.category). */
  category: string | null;
  /** Калькулятор товара (getCategories.calculator) — ключ priceListIndex. */
  calculator: string | null;
  /** Регион логиста: СПБ / МСК / КРД. */
  region: string | null;
  /** Как закупаем. */
  purchaseType: PayForm;
}

export interface Multipliers {
  nal: number;
  unnal: number;
  /** На каком уровне нашёлся коэффициент (для подсказки в форме); 'fallback' — резервная матрица. */
  from: { nal: Level | null; unnal: Level | null };
  /** Справочник маржи не загружен: множители из резервной матрицы, в базу ответов — null. */
  fallback: boolean;
}
export type Level = 'production' | 'category' | 'priceList' | 'region' | 'fallback';

type Row = { nal?: Num; unnal?: Num };

/** Множители для обеих форм продажи. */
export function multipliersFor(m: AnswerMargins | null, p: PriceInput): Multipliers {
  const pay = p.purchaseType === 'Нал' ? 'cash' : 'nonCash';
  const reg = regionKey(p.region);
  if (!hasMargins(m)) {
    const f = FALLBACK[pay][reg ?? 'СПБ'];
    return { nal: f['Нал'], unnal: f['Безнал'], from: { nal: 'fallback', unnal: 'fallback' }, fallback: true };
  }
  const priceListBd = p.calculator && reg ? m.priceListIndex?.[`${p.calculator}|${reg}`] || null : null;

  const levels: [Level, Row | undefined][] = [];
  const prod = String(p.production ?? '').trim();
  if (prod) levels.push(['production', (m.production ?? []).find(x => x.payment_type === pay && String(x.production ?? '').trim() === prod)]);
  if (priceListBd && p.category) {
    levels.push(['category', (m.category ?? []).find(x => x.price_list_bd === priceListBd && x.payment_type === pay && x.category === p.category)]);
  }
  if (priceListBd) {
    const pl = (m.priceList ?? []).find(x => x.peice_list_bd === priceListBd && x.payment_type === pay);
    if (pl) levels.push(['priceList', { nal: pl.effective_nal ?? pl.nal, unnal: pl.effective_unnal ?? pl.unnal }]);
  }
  const cands = (m.region ?? []).filter(x => x.payment_type === pay);
  levels.push(['region', (reg && cands.find(x => regionKey(x.region) === reg)) || cands[0]]);

  const pick = (key: 'nal' | 'unnal'): { coef: number | null; level: Level | null } => {
    const hit = levels.find(([, row]) => row && coefOf(row[key]) != null);
    return hit ? { coef: coefOf(hit[1]![key]), level: hit[0] } : { coef: null, level: null };
  };
  const a = pick('nal'), b = pick('unnal');
  return { nal: multiplierOf(a.coef), unnal: multiplierOf(b.coef), from: { nal: a.level, unnal: b.level }, fallback: false };
}

/** Округление до копеек как у коллег: toFixed(2) (1.005 → 1.00, не 1.01). */
export const round2 = (n: number) => Number(n.toFixed(2));
export const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** Цена менеджера при форме оплаты продажи sale. Форма не Нал/Безнал — без накрутки (у коллег — закупочная). */
export function managerPrice(purchase: number, mult: Pick<Multipliers, 'nal' | 'unnal'>, sale: PayForm | null): number {
  if (!Number.isFinite(purchase) || purchase <= 0) return 0;
  const k = sale === 'Нал' ? mult.nal : sale === 'Безнал' ? mult.unnal : 1;
  return round2(purchase * k);
}

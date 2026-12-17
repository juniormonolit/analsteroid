// Цена менеджера для формы «Ответить на запрос» — по инструкции коллег (MONOLITIKA_BUTTON.md, п. 4). Их файл
// src/utils/managerPrice.js нам не передан: реализовано по описанию. Пришлют — сверить с assert-answer.ts и заменить.
// Чистые функции без сети: их зовут и форма (живой пересчёт), и сервер.
//
//   множитель = 1 / (2 − коэффициент)       коэффициент 1,30 = маржа 30 % (не наценка): 1000 / 0,7 = 1428,57
//   цена менеджера = закупочная × множитель
//
// Коэффициент — из /api/margins по уровням, до первого заданного: production (по поставщику) → category
// (price_list_bd + категория товара) → priceList (peice_list_bd — опечатка в поле настоящая; effective_nal/unnal)
// → region. price_list_bd = priceListIndex["{calculator}|{region}"]. payment_type — как ЗАКУПАЕМ (Нал → cash,
// Безнал → nonCash); nal/unnal — как ПРОДАЁМ (форма оплаты задачи), ищутся независимо. Пусто или 1 — «не задано».
// Не задано нигде — множитель 1.
import type { AnswerMargins, PayForm } from './contract';

type Num = string | number | null | undefined;

/** Коэффициент из справочника: число ≠ 1 и > 0, иначе null («не задано»). */
export function coefOf(v: Num): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0 || n === 1) return null;
  return n;
}

/** 1 / (2 − k). k ≥ 2 бессмысленен (деление на 0 / отрицательная цена) — множитель 1. */
export function multiplierOf(coef: number | null): number {
  if (coef == null || coef >= 2) return 1;
  return 1 / (2 - coef);
}

const norm = (s: string | null | undefined) => String(s ?? '').trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');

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
  /** На каком уровне нашёлся коэффициент (для подсказки в форме). */
  from: { nal: Level | null; unnal: Level | null };
}
export type Level = 'production' | 'category' | 'priceList' | 'region';

/** Множители для обеих форм продажи. */
export function multipliersFor(m: AnswerMargins | null, p: PriceInput): Multipliers {
  if (!m) return { nal: 1, unnal: 1, from: { nal: null, unnal: null } };
  const pay = p.purchaseType === 'Нал' ? 'cash' : 'nonCash';
  const samePay = (x: { payment_type?: string | null }) => String(x.payment_type ?? '') === pay;
  const region = norm(p.region);
  const priceListBd = p.calculator && p.region
    ? m.priceListIndex?.[`${p.calculator}|${p.region}`]
      ?? Object.entries(m.priceListIndex ?? {}).find(([k]) => norm(k) === norm(`${p.calculator}|${p.region}`))?.[1]
      ?? null
    : null;

  const pick = (key: 'nal' | 'unnal'): { coef: number | null; level: Level | null } => {
    const prod = norm(p.production);
    if (prod) {
      const hit = (m.production ?? []).find(x => samePay(x) && norm(x.production) === prod && coefOf(x[key]) != null);
      if (hit) return { coef: coefOf(hit[key]), level: 'production' };
    }
    if (priceListBd) {
      const cat = norm(p.category);
      if (cat) {
        const hit = (m.category ?? []).find(x => samePay(x) && x.price_list_bd === priceListBd && norm(x.category) === cat && coefOf(x[key]) != null);
        if (hit) return { coef: coefOf(hit[key]), level: 'category' };
      }
      const eff = key === 'nal' ? 'effective_nal' : 'effective_unnal';
      const hit = (m.priceList ?? []).find(x => samePay(x) && x.peice_list_bd === priceListBd && coefOf(x[eff]) != null);
      if (hit) return { coef: coefOf(hit[eff]), level: 'priceList' };
    }
    if (region) {
      const hit = (m.region ?? []).find(x => samePay(x) && norm(x.region) === region && coefOf(x[key]) != null);
      if (hit) return { coef: coefOf(hit[key]), level: 'region' };
    }
    return { coef: null, level: null };
  };
  const a = pick('nal'), b = pick('unnal');
  return { nal: multiplierOf(a.coef), unnal: multiplierOf(b.coef), from: { nal: a.level, unnal: b.level } };
}

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** Цена менеджера при форме оплаты продажи sale. */
export function managerPrice(purchase: number, mult: Pick<Multipliers, 'nal' | 'unnal'>, sale: PayForm): number {
  if (!Number.isFinite(purchase) || purchase <= 0) return 0;
  return round2(purchase * (sale === 'Нал' ? mult.nal : mult.unnal));
}

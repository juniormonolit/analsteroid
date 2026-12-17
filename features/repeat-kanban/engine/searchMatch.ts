// Поиск на доске повторки — чистые функции (без БД и Битрикса; тест scripts/assert-repeat-search.ts).
// Владелец 17.12 (встреча, 15:01): «чтобы находило и по имени заказчика, и по товару, и по менеджеру, и по РОПу, короче
// что угодно». Правила — как у БЧ (big-deals-kanban/engine/filters.ts matchQuery): каждое слово запроса где угодно в
// строке поиска карточки, регистр, ё/е и порядок слов не важны; номер (#123) — заказчик, сделка, задача; запрос из цифр
// (≥ 5, в любом формате: «+7 (916) 123-45-67», «8916…», «123 45») — ещё и телефон. Телефоны — только цифры для сравнения:
// не выводятся и не логируются.
import { compactDigits, phoneKey } from '@/features/big-deals-kanban/engine/search';

export const searchNorm = (s: string | null | undefined) => String(s ?? '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();

export interface ParsedQuery {
  raw: string;
  /** Слова запроса (нормализованные) — все должны найтись в строке поиска. */
  words: string[];
  /** «#123» / «123» — номер заказчика, сделки или задачи. */
  num: number | null;
  /** Цифры запроса подряд, если запрос похож на телефон/число с разделителями (≥ 5 цифр). */
  phone: string | null;
}

export function parseQuery(raw: string | null | undefined): ParsedQuery | null {
  const q = searchNorm(raw).slice(0, 80);
  if (!q) return null;
  const num = /^#?\d{2,12}$/.test(q) ? Number(q.replace('#', '')) : null;
  const digits = compactDigits(q);
  const phone = digits && digits.length >= 5 ? phoneKey(digits) : null;
  return { raw: q, words: q.replace(/^#/, '').split(' ').filter(Boolean), num, phone };
}

export interface CardSearch {
  /** Строка поиска карточки (searchNorm): всё текстовое, что известно о заказчике. */
  hay: string;
  /** Номера: заказчик (контакт/компания), сделки, задача. */
  ids: number[];
  /** Телефоны заказчика — phoneKey (только цифры). */
  phones: string[];
}

export function matchCard(q: ParsedQuery, c: CardSearch): boolean {
  if (q.num !== null && c.ids.includes(q.num)) return true;
  if (q.phone && c.phones.some(p => p.includes(q.phone!))) return true;
  // «123 45» — число с пробелами (сумма, кусок номера): цифры подряд.
  if (q.phone && /\s/.test(q.raw) && c.hay.includes(q.phone)) return true;
  return q.words.length > 0 && q.words.every(w => c.hay.includes(w));
}

/** Склейка частей в строку поиска (нижний регистр, ё→е, без BB-кодов). Предел — чтобы снимок не раздувался. */
export const HAY_MAX = 4000;
export function hayOf(parts: (string | null | undefined)[]): string {
  return searchNorm(parts.filter(Boolean).join(' | ').replace(/\[\/?[a-z]+(?:=[^\]]*)?\]/gi, ' ')).slice(0, HAY_MAX);
}

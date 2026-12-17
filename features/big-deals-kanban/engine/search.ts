// Строка поиска карточки БЧ (чистая функция — без БД и Битрикса; тест scripts/assert-big-search.ts).
/** Предел строки поиска на карточку: снимок доски лежит в Redis целиком, описание задачи бывает длинным. */
export const SEARCH_MAX = 2000;
/** Строка поиска карточки (владелец 14.12: «поиск по слову… типа wired» → «в поисковых полях — да»): товары сделки,
 *  товарные группы и текст описания задачи (там же товары задачи, адрес, комментарий менеджера) — без BB-кодов,
 *  в нижнем регистре, ё→е (как lower() в filters.ts). Чат задачи не ищем (решение 14.12). */
export function searchTextOf(parts: { description?: string | null; products?: string[]; groups?: string[] }): string {
  const desc = (parts.description ?? '').replace(/\[\/?[a-z]+(?:=[^\]]*)?\]/gi, ' ');
  const text = [...(parts.products ?? []), ...(parts.groups ?? []), desc].join(' \n ')
    .replace(/[ \t\r\f\v\u00a0]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
  return text.toLowerCase().replace(/ё/g, 'е').slice(0, SEARCH_MAX);
}

// ── «Хочу искать по всем параметрам» (владелец 17.12) ──────────────────────────────────────────────
/** Предел второй строки поиска (поля сделки, которых нет на карточке): адрес, цели, комментарий сделки, РОП. */
export const SEARCH_EXTRA_MAX = 1500;
const norm = (s: string | null | undefined) => String(s ?? '').toLowerCase().replace(/ё/g, 'е');

/** Поля сделки и оргструктуры, которых нет на карточке, — строкой для поиска (нижний регистр, ё→е, без BB). */
export function searchExtraOf(p: { address?: string | null; purpose?: string | null; comment?: string | null; rop?: string | null }): string {
  const comment = (p.comment ?? '').replace(/\[\/?[a-z]+(?:=[^\]]*)?\]/gi, ' ');
  return norm([p.address, p.purpose, p.rop, comment].filter(Boolean).join(' \n '))
    .replace(/[ \t\r\f\v ]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim().slice(0, SEARCH_EXTRA_MAX);
}

/** Телефон → только цифры для сравнения: российский 11-значный (+7/8…) — последние 10 цифр. Короче 5 цифр — null. */
export function phoneKey(raw: string | null | undefined): string | null {
  const d = String(raw ?? '').replace(/\D/g, '');
  if (d.length < 5) return null;
  return d.length === 11 && (d[0] === '7' || d[0] === '8') ? d.slice(1) : d;
}

/** Запрос похож на телефон / число с разделителями: «+7 (916) 123-45-67», «8 916 123», «287 000» → цифры подряд. */
export function compactDigits(q: string): string | null {
  return /^[+\d\s()\-.]+$/.test(q.trim()) && /\d/.test(q) ? q.replace(/\D/g, '') : null;
}

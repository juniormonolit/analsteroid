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

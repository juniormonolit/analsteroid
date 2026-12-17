// Поиск на доске Задачника (встреча владельца 17.12: «чтобы туда можно было хуйнуть что угодно»). Образец — БЧ
// (features/big-deals-kanban/engine/search.ts + filters.ts): каждое слово запроса — где угодно в строке задачи, порядок
// слов и регистр не важны, ё→е; номер задачи / задачи Битрикса / сделки; телефон клиента — по цифрам в любом формате.
// ЧИСТЫЕ функции (сервер GET /api/tasker/tasks?q= и мок на клиенте). Тест — scripts/assert-tasker-search.ts.
// Скрытое (товары и товарные группы сделки, адрес, телефоны клиента) собирает сервер (engine/search.ts) и в ответ НЕ
// отдаёт: телефоны только для совпадения, нигде не показываются.
import { compactDigits, phoneKey } from '@/features/big-deals-kanban/engine/search';
import type { TaskerTask } from './types';

export const normSearch = (s: string | null | undefined) => String(s ?? '').toLowerCase().replace(/ё/g, 'е');
const noBb = (s: string | null | undefined) => String(s ?? '').replace(/\[\/?[a-z]+(?:=[^\]]*)?\]/gi, ' ');

/** Скрытые поля задачи для поиска (только сервер): товары, товарные группы, адрес — строкой; телефоны — ключами цифр. */
export interface TaskerSearchExtra { text: string; phones: string[] }

/** Всё видимое в карточке и окне — одной строкой: заказчик, сделка, люди, тема, текст задачи, отчёт, заметка. */
export function taskerSearchHay(t: TaskerTask, extra?: TaskerSearchExtra | null): string {
  return normSearch([
    t.title, noBb(t.body), t.metricLabel, t.departmentName,
    t.manager.name, t.rop?.name, t.assignee?.name, t.creator.name, t.director?.name,
    t.deal?.title, t.deal?.client, t.deal?.stage, t.deal?.managerName,
    noBb(t.doneNote), t.note?.text, t.returnComment,
    extra?.text,
  ].filter(Boolean).join('\n'));
}

/** Подходит ли задача под запрос: № задачи / задачи Битрикса / сделки; телефон клиента по цифрам (от 5);
 *  иначе каждое слово — где угодно (taskerSearchHay). Пустой запрос — подходит всё. */
export function matchTaskerQuery(t: TaskerTask, raw: string, extra?: TaskerSearchExtra | null): boolean {
  const q = normSearch(raw.trim());
  if (!q) return true;
  const id = /^[#№]?\s*\d+$/.test(q) ? q.replace(/\D/g, '') : null;
  if (id && [t.id, t.bitrixTaskId, t.dealId, t.deal?.dealId].some(x => x != null && String(x) === id)) return true;
  const digits = compactDigits(q);
  if (digits && digits.length >= 5) {
    const key = phoneKey(digits);
    if (key && extra?.phones.some(p => p.includes(key) || key.includes(p))) return true;
  }
  const hay = taskerSearchHay(t, extra);
  return q.replace(/[#№]/g, ' ').split(/\s+/).filter(Boolean).every(w => hay.includes(w));
}

/** Скрытая строка сделки (товары, группы, адрес) — нижний регистр, ё→е, без BB, не длиннее 2000. */
export function taskerExtraText(p: { products?: string[] | null; groups?: string[] | null; address?: string | null; client?: string | null }): string {
  return normSearch([...(p.products ?? []), ...(p.groups ?? []), p.address, p.client].filter(Boolean).join('\n')).slice(0, 2000);
}

// Поиск на доске логиста «по всем параметрам» (встреча владельца 17.12: «чтобы туда можно было хуйнуть что угодно»,
// как в канбане БЧ): заказчик, товар и товарная группа, менеджер, РОП, логист, № задачи/сделки, адрес, телефон по
// цифрам (только совпадение — номер нигде не показывается и не хранится, только цифры), текст запроса и комментарии,
// цена. Каждое слово — где угодно, порядок не важен, регистр и ё/е не важны. Чистые функции — тест
// scripts/assert-logist-search.ts.
import { compactDigits, phoneKey } from '@/features/big-deals-kanban/engine/search';
import { REQUEST_KIND_LABEL, type LogistTask } from './contract';

/** Предел строки поиска задачи: снимок доски живёт в памяти процесса, описание БП бывает длинным. */
export const LOGIST_SEARCH_MAX = 2500;

const norm = (s: string | null | undefined) => String(s ?? '').toLowerCase().replace(/ё/g, 'е');
const stripBb = (s: string) => s.replace(/\[\/?[a-z]+(?:=[^\]]*)?\]/gi, ' ');

/** Строка поиска из того, чего нет на карточке: описание запроса (товары, цены, адрес, комментарий менеджера),
 *  ответ логиста, товары и товарные группы сделки. Нижний регистр, ё→е, без BB-кодов. */
export function logistSearchText(p: { description?: string | null; result?: string | null; products?: string[]; groups?: string[] }): string {
  const text = [...(p.groups ?? []), ...(p.products ?? []), stripBb(p.description ?? ''), p.result ?? ''].join(' \n ')
    .replace(/[ \t\r\f\v ]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
  return norm(text).slice(0, LOGIST_SEARCH_MAX);
}

/** Телефоны из текста (заголовок БП, описание) + телефоны клиента сделки — только нормализованные цифры (phoneKey). */
export function logistPhones(texts: (string | null | undefined)[], dealPhones: readonly string[] = []): string[] {
  const out = new Set<string>(dealPhones);
  for (const t of texts) {
    for (const m of String(t ?? '').match(/\+?\d[\d\s()\-.]{8,}\d/g) ?? []) {
      const d = m.replace(/\D/g, '');
      if (d.length < 10 || d.length > 11) continue; // не телефон: сумма, объём, № сделки
      const k = phoneKey(d);
      if (k) out.add(k);
    }
  }
  return [...out].slice(0, 8);
}

/** Поля задачи, по которым ищет доска (search/phones — только сервер, в ответ не уходят: withCan). */
export type LogistSearchable = Pick<LogistTask, 'id' | 'title' | 'deal' | 'client' | 'manager' | 'logist' | 'project' | 'requestKind' | 'goodsSum' | 'result'>
  & { search?: string; phones?: string[] };

/** Всё, где ищется слово: заголовок (товарная группа, объём, адрес), заказчик, сделка и её стадия, люди (менеджер,
 *  логист, РОП менеджера), проект, тип запроса, суммы, ответ логиста и строка поиска (описание, товары сделки). */
export function logistHay(t: LogistSearchable, rop: string | null = null): string {
  const money = (n: number | null | undefined) => (n ? String(Math.round(n)) : '');
  return norm([
    t.title.raw, t.title.productGroup, t.title.volume, t.title.address, t.title.pickup ? 'самовывоз' : '',
    t.client, t.deal?.title, t.deal?.stageName,
    t.manager?.name, t.logist?.name, rop,
    t.project.name, t.project.region, t.requestKind ? REQUEST_KIND_LABEL[t.requestKind] : '',
    money(t.goodsSum), money(t.deal?.amount), money(t.deal?.soldAmount),
    t.result?.text, t.search,
  ].filter(Boolean).join('\n'));
}

/** Подходит ли задача под строку поиска: № задачи или сделки («#123» тоже); телефон по цифрам в любом формате;
 *  сумма с пробелами («287 000»); иначе каждое слово — где угодно в logistHay. */
export function matchLogistQuery(t: LogistSearchable, raw: string, rop: string | null = null): boolean {
  const q = norm(raw.trim());
  if (!q) return true;
  const id = /^#?\d+$/.test(q) ? q.replace('#', '') : null;
  if (id && (String(t.id) === id || String(t.deal?.id ?? '') === id)) return true;
  const digits = compactDigits(q);
  if (digits && digits.length >= 5) {
    const key = phoneKey(digits);
    if (key && t.phones?.some(p => p.includes(key))) return true;
  }
  const hay = logistHay(t, rop);
  if (digits && /\s/.test(q) && hay.includes(digits)) return true;
  return q.split(/\s+/).every(w => hay.includes(w));
}

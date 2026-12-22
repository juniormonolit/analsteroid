// Личный порядок колонок списка сделок (просьба 22.12: «менять очередность колонок перетаскиванием или в настройках»).
// Какие колонки показаны — решает отчёт (dealFields), порядок — человек: users.ui_prefs.dealColumnsOrder. Чистые функции,
// тест — scripts/assert-deal-column-order.ts. «№» и «#» всегда первые и не двигаются.
import { DEAL_FIELDS } from './dealFields';

/** «Товары КЦ» — не поле сделки (появляется, когда роут прислал отметки), но двигается наравне с остальными. */
export const KC_GOODS_COL = 'kc_goods';
const KNOWN = new Set<string>([KC_GOODS_COL, ...DEAL_FIELDS.map(f => f.key)]);

export const isDealColumnOrder = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length <= KNOWN.size && new Set(v).size === v.length && v.every(x => typeof x === 'string' && KNOWN.has(x));

/** Показанные колонки в личном порядке. Колонка, которой в сохранённом порядке нет, встаёт за своей соседкой слева. */
export function orderDealColumns(shown: string[], saved: readonly string[] | null | undefined): string[] {
  if (!saved?.length) return shown;
  const have = new Set(shown);
  const out = saved.filter(k => have.has(k));
  shown.forEach((k, i) => {
    if (out.includes(k)) return;
    out.splice(i === 0 ? 0 : out.indexOf(shown[i - 1]) + 1, 0, k);
  });
  return out;
}

/** Новый показанный порядок → что сохранить: скрытые сейчас колонки остаются за своими соседками. */
export function mergeDealColumnOrder(nextShown: string[], saved: readonly string[] | null | undefined): string[] {
  const vis = new Set(nextShown);
  const out = [...nextShown];
  (saved ?? []).forEach((k, i, all) => {
    if (vis.has(k)) return;
    out.splice(i === 0 ? 0 : out.indexOf(all[i - 1]) + 1, 0, k);
  });
  return out;
}

/** Перетащили колонку `from` на `to`: встаёт на её место (вправо — после неё, влево — перед ней). */
export function moveDealColumn(cols: string[], from: string, to: string): string[] {
  const a = cols.indexOf(from), b = cols.indexOf(to);
  if (a < 0 || b < 0 || a === b) return cols;
  const next = cols.filter(k => k !== from);
  next.splice(b, 0, from);
  return next;
}

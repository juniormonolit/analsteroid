// Раскрытие групп таблицы отчёта. Храним то, что пользователь РАСКРЫЛ: всё остальное свёрнуто,
// в том числе группы, появившиеся после обновления данных, смены периода или группировки
// (Стас 23.12: «всегда по дефолту должны быть свернуты»). ЧИСТЫЙ модуль —
// тест scripts/assert-report-group-defaults.ts.
export interface ExpandableRow {
  dimensionId: string;
  isGroup?: boolean;
  children?: ExpandableRow[];
}

export function toggleExpanded(expanded: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(expanded);
  if (!next.delete(id)) next.add(id);
  return next;
}

/** Поиск по таблице: запрос и группы, внутри которых есть найденное. */
export interface SearchOpen {
  query: string;
  ids: ReadonlySet<string>;
}

/**
 * Отбор строк поиском на любой глубине. Группа остаётся, если внутри есть найденное (и попадает в ids —
 * её надо раскрыть) или найдено название вложенной группы (тогда она целиком и свёрнута). Название
 * верхней группы считается только при topByName (свои группы без группировки).
 */
export function searchRows<T extends ExpandableRow>(rows: readonly T[], matches: (r: T) => boolean, topByName: boolean): { rows: T[]; ids: Set<string> } {
  const ids = new Set<string>();
  const walk = (list: readonly T[], byName: boolean): T[] => list.flatMap(r => {
    if (!r.isGroup) return matches(r) ? [r] : [];
    const inside = walk((r.children ?? []) as T[], true);
    const named = byName && matches(r);
    if (inside.length) {
      ids.add(r.dimensionId);
      return [named ? r : { ...r, children: inside }];
    }
    return named ? [r] : [];
  });
  return { rows: walk(rows, topByName), ids };
}

/** Что раскрыто во время поиска: найденное плюс-минус то, что пользователь переключил сам. */
export function openWhileSearching(found: ReadonlySet<string>, toggled: ReadonlySet<string>): Set<string> {
  const open = new Set(found);
  for (const id of toggled) if (!open.delete(id)) open.add(id);
  return open;
}

/** Все группы вместе с вложенными — для «Развернуть всё». */
export function groupIds(rows: readonly ExpandableRow[]): string[] {
  return rows.flatMap(r => (r.isGroup ? [r.dimensionId, ...groupIds(r.children ?? [])] : []));
}

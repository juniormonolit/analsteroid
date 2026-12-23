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

/** Все группы вместе с вложенными — для «Развернуть всё». */
export function groupIds(rows: readonly ExpandableRow[]): string[] {
  return rows.flatMap(r => (r.isGroup ? [r.dimensionId, ...groupIds(r.children ?? [])] : []));
}

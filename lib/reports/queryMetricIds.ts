/**
 * Набор метрик запроса отчёта (#14617). Он же — часть ключа запроса: тело и ключ обязаны совпадать,
 * иначе возвращённая колонка остаётся с прочерком без нового запроса.
 */
export function queryMetricIds(opts: {
  /** Всё, что уже подгружали: удаление колонки не перезапрашивает. */
  fetched: string[];
  shown: string[];
  sortBy: string | null;
  /** Метрики с включённым фильтром или сортировкой по цвету. */
  filtered: string[];
  /** Метрики, которые сервер и так отдаёт по 'all_core'. */
  coreIds: ReadonlySet<string>;
}): string[] {
  const { fetched, shown, sortBy, filtered, coreIds } = opts;
  const shownAll = shown.includes('all_core');
  // Фильтр или сортировка по скрытой колонке без её значений дают пустую таблицу. При 'all_core'
  // не добавляем: показано всё, что пришло, и лишняя метрика стала бы лишней колонкой.
  const hidden = shownAll ? [] : [
    ...(sortBy && sortBy !== '__responsible__' ? [sortBy.split('::')[0]] : []),
    ...filtered,
  ];
  const ids = new Set([...fetched, ...(shownAll ? [] : shown), ...hidden]);
  const withCore = ids.delete('all_core') || shownAll;
  const explicit = [...ids].filter(id => !withCore || !coreIds.has(id)).sort();
  return withCore ? ['all_core', ...explicit] : explicit;
}

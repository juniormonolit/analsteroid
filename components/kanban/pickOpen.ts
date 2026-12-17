// Выбор снимка открытой задачи для useOpenTask (вынесено, чтобы тестировать без React).

/**
 * Что показывать в окне: свежий ответ действия для этого id → карточка доски → последний снимок (задачи на доске нет).
 * Чистая — тест scripts/assert-big-window-fresh.ts.
 */
export function pickOpen<T extends { id: number }>(id: number, find: (id: number) => T | null | undefined, last: T | null, fresh: T | null): T | null {
  if (!id) return null;
  if (fresh?.id === id) return fresh;
  const found = find(id);
  if (found) return found;
  return last?.id === id ? last : null;
}

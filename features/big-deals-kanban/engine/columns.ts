// Колонки, доступные задаче в её проекте (16.12, «А колонка есть»). Чистая функция — без сети (test:big-related).
import { BIG_COLUMNS, type BigColumnKey } from './config';

type ColumnDef = typeof BIG_COLUMNS[number];

/** Колонки чипа: колонки проекта задачи (+ текущая, даже если её стадии нет) в порядке общей сетки; missing — остальные.
 *  allowed не пришёл (доска ещё грузится) — все колонки, как раньше; сервер всё равно проверит. */
export function columnsForGroup(allowed: readonly BigColumnKey[] | null | undefined, current: BigColumnKey): { shown: ColumnDef[]; missing: ColumnDef[] } {
  if (!allowed) return { shown: [...BIG_COLUMNS], missing: [] };
  const ok = new Set<BigColumnKey>([...allowed, current]);
  return { shown: BIG_COLUMNS.filter(c => ok.has(c.key)), missing: BIG_COLUMNS.filter(c => !ok.has(c.key)) };
}

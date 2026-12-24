// Кэши строк в памяти движков отчётов — с потолком (зависание прода 24.12).
//
// До этого каждый движок держал свой Map без вытеснения: срок жизни проверялся только при повторном
// обращении к тому же ключу, а просроченные записи (тысячи строк × десятки метрик) оставались в куче
// до перезапуска процесса. Любая смена периода/фильтра добавляла новую запись навсегда.
//
// Здесь: просроченное удаляется, а общий бюджет «ячеек» (строки × колонки) один на ВСЕ движки —
// потолок памяти не растёт с их числом. Вытесняется давно не нужное (LRU). Промах безопасен:
// строки лежат ещё и в Redis.
const MAX_CELLS = Number(process.env.REPORTS_ROW_CACHE_MAX_CELLS) || 1_500_000;
const MAX_ENTRIES = 300;

interface Slot { value: { at: number }; cells: number; ttlMs: number }

/** Общее хранилище: ключ — «движок\0ключ». */
export class CellBudget {
  readonly slots = new Map<string, Slot>();
  cells = 0;
  readonly maxCells: number;
  readonly maxEntries: number;
  constructor(maxCells: number, maxEntries: number) { this.maxCells = maxCells; this.maxEntries = maxEntries; }

  drop(k: string): void {
    const s = this.slots.get(k);
    if (!s) return;
    this.slots.delete(k);
    this.cells -= s.cells;
  }

  put(k: string, slot: Slot): void {
    this.drop(k);
    const now = Date.now();
    for (const [key, s] of this.slots) if (now - s.value.at > s.ttlMs) this.drop(key);
    if (slot.cells > this.maxCells / 2) return; // один гигант не вытесняет всё остальное
    this.slots.set(k, slot);
    this.cells += slot.cells;
    for (const key of this.slots.keys()) {
      if (this.cells <= this.maxCells && this.slots.size <= this.maxEntries) break;
      this.drop(key); // Map идёт в порядке вставки — первым уходит давно не нужное
    }
  }
}

declare global {
  // eslint-disable-next-line no-var
  var __analsteroidReportRowBudget: CellBudget | undefined;
}
const shared = (globalThis.__analsteroidReportRowBudget ??= new CellBudget(MAX_CELLS, MAX_ENTRIES));

const rowCells = (rows: readonly object[]): number => (rows.length ? rows.length * Object.keys(rows[0]).length : 1);

/** Кэш строк одного движка: get/set как у Map; записи — { rows, at }. */
export function createRowCache<T extends { rows: readonly object[]; at: number }>(name: string, ttlMs: number, budget: CellBudget = shared) {
  const full = (key: string) => `${name}\0${key}`;
  return {
    get(key: string): T | undefined {
      const k = full(key);
      const s = budget.slots.get(k);
      if (!s) return undefined;
      if (Date.now() - s.value.at > ttlMs) { budget.drop(k); return undefined; }
      budget.slots.delete(k);
      budget.slots.set(k, s); // LRU: свежее использование — в конец
      return s.value as T;
    },
    set(key: string, value: T): void {
      budget.put(full(key), { value, cells: rowCells(value.rows), ttlMs });
    },
  };
}

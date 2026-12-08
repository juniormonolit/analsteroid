'use client';
// Режим «Выбрать» на доске (ТЗ 08.12 «единый канбан», этап 1; вынесен из канбана больших): галочки на карточках,
// «выбрать все» в колонке, панель массовых действий. Ключ — id задачи (большие, Задачник) или ключ заказчика (повторка).
import { useCallback, useMemo, useState } from 'react';

export interface SelectApi<T, K = number> { has: (key: K) => boolean; toggle: (c: T) => void; addAll: (cs: T[]) => void }

/** enabled — можно ли выбирать вообще (права); select = null, пока режим выключен. */
export function useSelection<T, K = number>(keyOf: (c: T) => K, enabled: boolean) {
  const [mode, setMode] = useState(false);
  const [selected, setSelected] = useState<Map<K, T>>(new Map());
  const exit = useCallback(() => { setMode(false); setSelected(new Map()); }, []);
  const clear = useCallback(() => setSelected(new Map()), []);
  const select: SelectApi<T, K> | null = useMemo(() => (mode && enabled ? {
    has: k => selected.has(k),
    toggle: c => setSelected(m => { const n = new Map(m); const k = keyOf(c); if (n.has(k)) n.delete(k); else n.set(k, c); return n; }),
    addAll: cs => setSelected(m => { const n = new Map(m); for (const c of cs) n.set(keyOf(c), c); return n; }),
  } : null), [mode, enabled, selected, keyOf]);
  return { mode, setMode, exit, selected, setSelected, clear, select };
}

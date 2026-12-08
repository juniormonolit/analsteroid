'use client';
// Поиск по доске (ТЗ 08.12 «единый канбан», этап 1; одинаковый код был в больших и повторке): ввод — сразу, в адрес
// (и запрос) — через паузу. onCommit — что ещё сделать при применении (повторка сбрасывает «показать ещё»).
import { useEffect, useRef, useState } from 'react';

export function useDebouncedSearch(q: string, setQ: (v: string) => void, { delay = 400, onCommit, syncFromUrl = false }: {
  delay?: number; onCommit?: (v: string) => void;
  /** Поиск поменялся снаружи (назад/вперёд, сброс фильтров) — переписать поле (у больших так было). */
  syncFromUrl?: boolean;
} = {}) {
  const [input, setInput] = useState(q);
  useEffect(() => { if (syncFromUrl) setInput(q); }, [q, syncFromUrl]);
  const commitCb = useRef(onCommit);
  commitCb.current = onCommit;
  useEffect(() => {
    const v = input.trim();
    if (v === q) return;
    const t = setTimeout(() => { setQ(v); commitCb.current?.(v); }, delay);
    return () => clearTimeout(t);
  }, [input, q, setQ, delay]);
  /** Очистить сразу, без паузы. */
  const clear = () => { setInput(''); if (q) { setQ(''); commitCb.current?.(''); } };
  return { input, setInput, clear };
}

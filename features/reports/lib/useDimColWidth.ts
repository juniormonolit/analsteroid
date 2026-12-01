'use client';
// Ширина колонки названий, которую пользователь оттягивает мышью или пальцем за правый край
// заголовка (идеи Смекалова 11.11 и 23.11: «хочу оттянуть эту штуку — увидеть название источника
// или товара при детальном просмотре», «хочу двигать столбцы и видеть названия»).
//   - колонка измерения таблицы отчёта (менеджер / товар / источник / клиент…) — одна ширина и для
//     основного отчёта, и для мини-отчёта в дрилл-дауне (useDimColWidth);
//   - колонка «Товар» в «По товарам: детально» (ProductDetailView).
// Ширина живёт в localStorage браузера. null — ширина по умолчанию. Двойной клик по ручке — сброс.
import { useCallback, useEffect, useState } from 'react';

export const DIM_COL_MIN = 140;
export const DIM_COL_MAX = 900;

function read(key: string): number | null {
  try {
    const n = Number(localStorage.getItem(key));
    return Number.isFinite(n) && n >= DIM_COL_MIN ? Math.min(n, DIM_COL_MAX) : null;
  } catch { return null; }
}

export function useColWidth(key: string): [number | null, (w: number | null, persist?: boolean) => void] {
  // Читаем после монтирования — на сервере localStorage нет (иначе гидрация разъедется).
  const [width, setWidthState] = useState<number | null>(null);
  useEffect(() => {
    setWidthState(read(key));
    const sync = () => setWidthState(read(key));
    window.addEventListener(key, sync);
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener(key, sync); window.removeEventListener('storage', sync); };
  }, [key]);
  const setWidth = useCallback((w: number | null, persist = true) => {
    const v = w === null ? null : Math.round(Math.min(DIM_COL_MAX, Math.max(DIM_COL_MIN, w)));
    setWidthState(v);
    if (!persist) return;
    try {
      if (v === null) localStorage.removeItem(key); else localStorage.setItem(key, String(v));
    } catch { /* приватный режим — ширина живёт до перезагрузки */ }
    window.dispatchEvent(new Event(key));
  }, [key]);
  return [width, setWidth];
}

export const useDimColWidth = () => useColWidth('report-dim-col-width');

/** Начать перетаскивание ручки: getStart — текущая ширина колонки в px, set — useColWidth-сеттер. */
export function startColResize(e: React.PointerEvent<HTMLElement>, getStart: () => number, set: (w: number | null, persist?: boolean) => void) {
  e.preventDefault(); e.stopPropagation();
  const handle = e.currentTarget;
  handle.setPointerCapture(e.pointerId);
  const x0 = e.clientX;
  const w0 = getStart();
  let last = w0;
  const move = (ev: PointerEvent) => { last = w0 + ev.clientX - x0; set(last, false); };
  const up = () => {
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', up);
    handle.removeEventListener('pointercancel', up);
    set(last);
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', up);
  handle.addEventListener('pointercancel', up);
}

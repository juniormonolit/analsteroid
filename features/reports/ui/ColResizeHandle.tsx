'use client';
// Ручка ширины колонки на правом краю заголовка <th> (у <th> должен быть position: relative/sticky).
// Тянуть — шире/уже (мышь и палец), двойной клик — ширина по умолчанию. На таче линия видна всегда
// (hover нет), на десктопе — при наведении. См. features/reports/lib/useDimColWidth.ts.
import { startColResize } from '@/features/reports/lib/useDimColWidth';

export function ColResizeHandle({ getStart, set, label = 'Ширина колонки' }: {
  getStart: () => number;
  set: (w: number | null, persist?: boolean) => void;
  label?: string;
}) {
  return (
    <span
      role="separator" aria-orientation="vertical" aria-label={label}
      title="Потяните, чтобы изменить ширину колонки · двойной клик — по умолчанию"
      onPointerDown={e => startColResize(e, getStart, set)}
      onClick={e => e.stopPropagation()}
      onDoubleClick={e => { e.stopPropagation(); set(null); }}
      className="absolute top-0 -right-1.5 z-10 h-full w-3 cursor-col-resize touch-none select-none group/resize flex justify-center"
    >
      <span className="h-full w-0.5 bg-[var(--color-accent)] opacity-0 pointer-coarse:opacity-40 group-hover/resize:opacity-100 transition-opacity" />
    </span>
  );
}

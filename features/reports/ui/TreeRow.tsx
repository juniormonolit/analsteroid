'use client';

// Дерево с галочками: «Отделы и менеджеры» (FilterBar) и «Проекты» (SourceAttrPicker).
import { useState, useRef, useEffect } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

type CheckState = 'none' | 'some' | 'all';

function getCheckState(ids: string[], selected: Set<string>): CheckState {
  const count = ids.filter(id => selected.has(id)).length;
  if (count === 0) return 'none';
  if (count === ids.length) return 'all';
  return 'some';
}

function DeptCheckbox({ state, onChange, label }: { state: CheckState; onChange: () => void; label?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some';
  }, [state]);
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={state === 'all'}
      onChange={onChange}
      aria-label={label}
      // relative z-10: 44px-зона стрелки (.tap-target) накрывала галочку, и клик по ней раскрывал строку.
      className="relative z-10 accent-[var(--color-accent)] w-4 h-4 sm:w-3.5 sm:h-3.5 flex-shrink-0 cursor-pointer"
    />
  );
}

// Строка дерева с галочкой и раскрытием — общая для города, отдела и бренда проектов.
export function TreeRow({
  name, ids, selected, onToggle, depth, defaultExpanded = false, children,
}: {
  name: string; ids: string[]; selected: Set<string>;
  onToggle: (ids: string[], forceOn?: boolean) => void;
  depth: number; defaultExpanded?: boolean;
  /** Нет детей — нет и стрелки. */
  children?: React.ReactNode;
}) {
  const hasChildren = !!children;
  const [expanded, setExpanded] = useState(defaultExpanded); // collapsed to first level by default
  const state = getCheckState(ids, selected);

  function handleCheck() { onToggle(ids, state !== 'all'); }

  // Строки ≥44px на телефоне (CLAUDE.md, правило 6), на десктопе — прежняя плотность.
  return (
    <div>
      <div
        className="flex items-center gap-1.5 min-h-11 sm:min-h-0 py-1.5 hover:bg-[var(--color-bg-hover)] cursor-pointer select-none"
        style={{ paddingLeft: `${8 + depth * 16}px`, paddingRight: '8px' }}
      >
        <button
          type="button"
          aria-label={hasChildren ? (expanded ? 'Свернуть' : 'Раскрыть') : undefined}
          aria-expanded={hasChildren ? expanded : undefined}
          className="tap-target flex-shrink-0 text-[var(--color-text-muted)] w-4 h-4 flex items-center justify-center"
          onClick={e => { e.stopPropagation(); if (hasChildren) setExpanded(v => !v); }}
        >
          {hasChildren
            ? (expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />)
            : <span className="w-3" />
          }
        </button>
        <DeptCheckbox state={state} onChange={handleCheck} label={name} />
        <span
          className={`text-sm truncate flex-1 ${depth === 0 ? 'font-medium text-[var(--color-accent)]' : 'text-[var(--color-text)]'}`}
          onClick={handleCheck}
        >
          {name}
        </span>
      </div>
      {hasChildren && expanded && <div>{children}</div>}
    </div>
  );
}

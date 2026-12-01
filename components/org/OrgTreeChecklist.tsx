'use client';
// Дерево оргструктуры до менеджеров с тристейт-галочками (вынесено из редактора сценариев бота, ScenarioEditor):
// отдел = галочка на всех менеджеров поддерева, выбор — bitrix id менеджеров. Данные — OrgTreeNode из
// lib/org/salesOrgTree.ts (поддерево «Отдел продаж», только manager*-аккаунты).
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { OrgTreeNode } from '@/lib/org/salesOrgTreeTypes';

export type { OrgTreeNode };

export function subtreeManagerIds(n: OrgTreeNode): number[] {
  return [...n.managers.map(m => m.bitrixId), ...n.children.flatMap(subtreeManagerIds)];
}
export function nodeMatches(n: OrgTreeNode, q: string): boolean {
  return !q || n.name.toLowerCase().includes(q) || n.managers.some(m => m.name.toLowerCase().includes(q)) || n.children.some(c => nodeMatches(c, q));
}

export function TriCheckbox({ state, onChange }: { state: 'none' | 'some' | 'all'; onChange: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = state === 'some'; }, [state]);
  // Без tap-target: его 44px-зона накрывала бы соседнюю стрелку (клик по галке разворачивал ветку).
  return <input ref={ref} type="checkbox" checked={state === 'all'} onChange={onChange} className="accent-[var(--color-accent)] w-4 h-4 shrink-0 cursor-pointer" />;
}

export function OrgNodeRow({ node, depth, selected, onToggle, q }: { node: OrgTreeNode; depth: number; selected: Set<number>; onToggle: (ids: number[], on: boolean) => void; q: string }) {
  const ids = useMemo(() => subtreeManagerIds(node), [node]);
  const count = ids.filter(id => selected.has(id)).length;
  const state = count === 0 ? 'none' : count === ids.length ? 'all' : 'some';
  const [expanded, setExpanded] = useState(depth === 0);
  const open = expanded || !!q; // при поиске раскрываем всё совпавшее
  const kids = node.children.filter(c => nodeMatches(c, q));
  const people = node.managers.filter(m => !q || m.name.toLowerCase().includes(q) || node.name.toLowerCase().includes(q));
  return (
    <div>
      <div className="flex items-center gap-2 min-h-10 hover:bg-[var(--color-bg-hover)] select-none" style={{ paddingLeft: 8 + depth * 14, paddingRight: 8 }}>
        <button type="button" onClick={() => setExpanded(v => !v)} aria-label={open ? 'Свернуть' : 'Развернуть'}
          className="h-8 w-8 shrink-0 flex items-center justify-center rounded-md text-[var(--color-text-muted)] hover:bg-[var(--color-border)]">
          {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        </button>
        <TriCheckbox state={state} onChange={() => onToggle(ids, state !== 'all')} />
        <span onClick={() => onToggle(ids, state !== 'all')} className={`flex-1 truncate text-sm cursor-pointer ${depth === 0 ? 'font-medium text-[var(--color-accent)]' : 'text-[var(--color-text)]'}`}>{node.name}</span>
        <span className="text-[10.5px] tabular-nums text-[var(--color-text-muted)]">{count ? `${count}/` : ''}{ids.length}</span>
      </div>
      {open && (
        <div>
          {kids.map(c => <OrgNodeRow key={c.id} node={c} depth={depth + 1} selected={selected} onToggle={onToggle} q={q} />)}
          {people.map(m => {
            const on = selected.has(m.bitrixId);
            return (
              <label key={m.bitrixId} className="flex items-center gap-2 min-h-10 hover:bg-[var(--color-bg-hover)] cursor-pointer" style={{ paddingLeft: 8 + (depth + 1) * 14 + 40, paddingRight: 8 }}>
                <input type="checkbox" checked={on} onChange={() => onToggle([m.bitrixId], !on)} className="accent-[var(--color-accent)] w-4 h-4 shrink-0" />
                <span className="truncate text-sm text-[var(--color-text)]">{m.name}</span>
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}


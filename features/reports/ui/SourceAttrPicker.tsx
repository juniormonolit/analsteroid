'use client';

// «Проекты» (задача 14090): проект / тип / вид источника сделки. Вид и поведение — как у
// DepartmentPicker (FilterBar.tsx): поповер, поиск, галочки, «Очистить», «Отмена»/«Применить».
// «Проект» — дерево «бренд → проекты» на тех же строках, что у отделов (TreeRow).
import { useState } from 'react';
import { ChevronDown, ChevronRight, FolderKanban, X } from 'lucide-react';
import { Popover } from '@/components/ui/Popover';
import {
  ATTR_OPTIONS, ATTR_SECTIONS, attrChips, compressProjects, expandProjects, searchProjectTree, type AttrSelection,
} from '@/lib/marketing/sourceFilter';
import { TreeRow } from './TreeRow';
import type { SourceAttrKey } from '@/lib/marketing/sourceAttrs';

const NONE: AttrSelection = { project: [], channel: [], kind: [] };
const count = (s: AttrSelection) => ATTR_SECTIONS.reduce((n, { key }) => n + s[key].length, 0);

export function SourceAttrPicker({ value, onChange }: { value: AttrSelection; onChange: (v: AttrSelection) => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<AttrSelection>(value);
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<Set<SourceAttrKey>>(new Set());
  const q = search.trim().toLowerCase();
  // Проекты в черновике — по одному (как галочки отделов), в бренды сворачиваются при «Применить».
  const brands = searchProjectTree(q);
  const checked = new Set(draft.project);
  const sections = ATTR_SECTIONS.map(s => ({
    ...s,
    options: s.key === 'project' ? [] : q ? ATTR_OPTIONS[s.key].filter(o => o.label.toLowerCase().includes(q)) : ATTR_OPTIONS[s.key],
  })).filter(s => !q || (s.key === 'project' ? brands.length > 0 : s.options.length > 0));
  const selected = count(value);

  function toggle(key: SourceAttrKey, v: string) {
    setDraft(d => ({ ...d, [key]: d[key].includes(v) ? d[key].filter(x => x !== v) : [...d[key], v] }));
  }

  function toggleProjects(ids: string[], forceOn?: boolean) {
    setDraft(d => {
      const next = new Set(d.project);
      const on = forceOn ?? !ids.every(id => next.has(id));
      ids.forEach(id => { if (on) next.add(id); else next.delete(id); });
      return { ...d, project: [...next] };
    });
  }

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        if (o) {
          setDraft({ ...value, project: expandProjects(value.project) });
          setSearch('');
          setExpanded(new Set(ATTR_SECTIONS.filter(s => value[s.key].length).map(s => s.key)));
        }
        setOpen(o);
      }}
      align="end"
      className="w-[300px] max-w-[calc(100vw-16px)] flex flex-col overflow-hidden"
      trigger={
        <button
          className={`flex items-center gap-2 px-3 py-1.5 border rounded-lg text-sm transition-colors ${
            selected > 0
              ? 'border-[var(--color-accent)] text-[var(--color-accent)]'
              : 'border-[var(--color-border)] hover:border-[var(--color-border-focus)] text-[var(--color-text)]'
          }`}
        >
          <FolderKanban size={14} />
          <span className="whitespace-nowrap">{selected > 0 ? `Проекты: ${selected}` : 'Все проекты'}</span>
          <ChevronDown size={14} className="text-[var(--color-text-muted)]" />
        </button>
      }
    >
      <div className="flex items-center justify-between px-3 py-2 border-b border-[var(--color-border)] flex-shrink-0">
        <span className="text-sm font-medium text-[var(--color-text)]">Проекты</span>
        {count(draft) > 0 && (
          <button onClick={() => setDraft(NONE)} className="text-xs text-[var(--color-accent)] hover:underline">Очистить</button>
        )}
      </div>
      <div className="p-2 border-b border-[var(--color-border)] flex-shrink-0">
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Поиск…"
          aria-label="Поиск проекта, типа или вида"
          // text-base на мобиле — иначе iOS зумит при фокусе
          className="w-full text-base sm:text-sm border border-[var(--color-border)] rounded-md px-2 py-1.5 bg-[var(--color-bg)] text-[var(--color-text)] outline-none focus:border-[var(--color-accent)]"
        />
      </div>
      <div className="overflow-y-auto flex-1 py-1 max-h-[min(300px,50dvh)] sm:max-h-[300px]">
        {sections.length === 0 && <div className="px-3 py-4 text-xs text-[var(--color-text-muted)]">Ничего не нашлось</div>}
        {sections.map(s => {
          const isOpen = !!q || expanded.has(s.key);
          const picked = s.key === 'project' ? compressProjects(draft.project).length : draft[s.key].length;
          return (
            <div key={s.key}>
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => setExpanded(prev => {
                  const next = new Set(prev);
                  if (next.has(s.key)) next.delete(s.key); else next.add(s.key);
                  return next;
                })}
                className="w-full flex items-center gap-1.5 px-2 min-h-11 sm:min-h-0 py-1.5 text-left hover:bg-[var(--color-bg-hover)]"
              >
                <span className="w-4 flex justify-center text-[var(--color-text-muted)]">
                  {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                </span>
                <span className="flex-1 text-sm text-[var(--color-text)]">{s.label}</span>
                {picked > 0 && <span className="text-xs text-[var(--color-accent)] tabular-nums">{picked}</span>}
              </button>
              {isOpen && s.key === 'project' && brands.map(({ node, shown }) => (
                // key с признаком поиска: при поиске бренд сразу раскрыт, без него — свёрнут.
                <TreeRow
                  key={`${q ? 'q:' : ''}${node.value}`}
                  name={node.label}
                  ids={node.projects.map(p => p.value)}
                  selected={checked}
                  onToggle={toggleProjects}
                  depth={1}
                  defaultExpanded={!!q}
                >
                  {node.projects.length > 1
                    ? shown.map(p => (
                        <TreeRow key={p.value} name={p.label} ids={[p.value]} selected={checked} onToggle={toggleProjects} depth={2} />
                      ))
                    : null}
                </TreeRow>
              ))}
              {isOpen && s.options.map(o => (
                <label
                  key={o.value}
                  className="flex items-center gap-1.5 min-h-11 sm:min-h-0 py-1.5 pl-[30px] pr-2 hover:bg-[var(--color-bg-hover)] cursor-pointer select-none"
                >
                  <input
                    type="checkbox"
                    checked={draft[s.key].includes(o.value)}
                    onChange={() => toggle(s.key, o.value)}
                    className="accent-[var(--color-accent)] w-4 h-4 sm:w-3.5 sm:h-3.5 flex-shrink-0 cursor-pointer"
                  />
                  <span className="text-sm text-[var(--color-text)] truncate flex-1 min-w-0" title={o.label}>{o.label}</span>
                </label>
              ))}
            </div>
          );
        })}
      </div>
      <div className="flex items-center justify-end gap-2 px-3 py-2 border-t border-[var(--color-border)] flex-shrink-0">
        <button onClick={() => setOpen(false)} className="px-3 min-h-11 sm:min-h-0 sm:py-1.5 text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors">Отмена</button>
        <button onClick={() => { onChange({ ...draft, project: compressProjects(draft.project) }); setOpen(false); }} className="px-4 min-h-11 sm:min-h-0 sm:py-1.5 text-sm bg-[var(--color-accent)] text-[var(--color-text-inverse)] rounded-lg hover:opacity-90 transition-opacity">Применить</button>
      </div>
    </Popover>
  );
}

/** Выбранное — чипами над таблицей (тот же вид, что у чипов «Фильтра сделок»). */
export function SourceAttrChips({ value, onChange }: { value: AttrSelection; onChange: (v: AttrSelection) => void }) {
  const chips = attrChips(value);
  if (chips.length === 0) return null;
  return (
    <div className="mx-3 sm:mx-6 mt-3 flex min-w-0 flex-wrap items-center gap-1.5">
      {chips.map(c => (
        <span key={`${c.key}:${c.value}`} title={c.text}
          className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-full border border-[var(--color-accent)]/40 bg-[var(--color-bg-surface)] py-0.5 pl-2.5 pr-1 text-xs text-[var(--color-text)]">
          <span className="min-w-0 truncate">{c.text}</span>
          <button type="button" onClick={() => onChange({ ...value, [c.key]: value[c.key].filter(x => x !== c.value) })}
            aria-label={`Убрать: ${c.text}`}
            className="tap-target shrink-0 rounded-full p-0.5 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-negative)]">
            <X size={12} />
          </button>
        </span>
      ))}
    </div>
  );
}

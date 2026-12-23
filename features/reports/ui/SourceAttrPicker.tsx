'use client';

// «Проекты» (задача 14090): проект / тип / вид источника сделки. Вид и поведение — как у
// DepartmentPicker (FilterBar.tsx): поповер, поиск, галочки, «Очистить», «Отмена»/«Применить».
// «Проект» — плоский список: каждый проект («Велесарк · СПб · SEO») отдельной строкой (14199).
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, FolderKanban, X } from 'lucide-react';
import { Popover } from '@/components/ui/Popover';
import {
  ATTR_OPTIONS, ATTR_SECTIONS, applyProjects, attrChips, expandProjects, projectSummary, projectTitle, type AttrSelection,
} from '@/lib/marketing/sourceFilter';
import { createProjectSearch, highlightParts, searchMatcher, sourceTitle, type SourceNames } from '@/lib/marketing/projectSearch';
import { useMarketingCatalog } from '@/features/marketing/lib/useMarketingCatalog';
import type { SourceAttrKey } from '@/lib/marketing/sourceAttrs';

const NONE: AttrSelection = { project: [], channel: [], kind: [] };
const count = (s: AttrSelection) => ATTR_SECTIONS.reduce((n, { key }) => n + s[key].length, 0);
const SHOWN_SOURCES = 2;
const NO_NAMES: SourceNames = {};

/** Названия источников приходят с сервера и только тем, кому они положены. */
function useSourceNames(enabled: boolean): SourceNames {
  return useQuery({
    queryKey: ['source-names'],
    queryFn: async () => {
      const res = await fetch('/api/catalog/source-names');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return ((await res.json()) as { names: SourceNames }).names;
    },
    staleTime: 10 * 60 * 1000,
    enabled,
  }).data ?? NO_NAMES;
}

function Highlight({ text, query }: { text: string; query: string }) {
  return highlightParts(text, query).map((p, i) => p.hit
    ? <mark key={i} className="bg-transparent font-semibold text-[var(--color-accent)]">{p.text}</mark>
    : p.text);
}

/** Строка под проектом: по каким источникам он нашёлся. */
function MatchedSources({ names, query }: { names: string[] | undefined; query: string }) {
  if (!names) return null;
  return (
    <span className="block text-xs text-[var(--color-text-muted)]">
      {names.slice(0, SHOWN_SOURCES).map(n => (
        <span key={n} title={n} className="block line-clamp-2 break-words"><Highlight text={sourceTitle(n)} query={query} /></span>
      ))}
      {names.length > SHOWN_SOURCES && <span className="block">ещё {names.length - SHOWN_SOURCES}</span>}
    </span>
  );
}

export function SourceAttrPicker({ value, onChange }: { value: AttrSelection; onChange: (v: AttrSelection) => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<AttrSelection>(value);
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<Set<SourceAttrKey>>(new Set());
  const q = search.trim();
  const match = searchMatcher(q);
  // Новые источники, которых ещё нет в файле маркетинга, — из общего справочника.
  const catalog = useMarketingCatalog(open).data?.sources;
  const names = useSourceNames(open);
  const bySources = Object.keys(names).length > 0;
  const findProjects = useMemo(() => createProjectSearch(catalog, names), [catalog, names]);
  // Проекты в черновике — по одному.
  const projects = findProjects(q);
  const checked = new Set(draft.project);
  const sections = ATTR_SECTIONS.map(s => ({
    ...s,
    options: s.key === 'project' ? [] : q ? ATTR_OPTIONS[s.key].filter(o => match.text(o.label)) : ATTR_OPTIONS[s.key],
  })).filter(s => !q || (s.key === 'project' ? projects.length > 0 : s.options.length > 0));
  const selected = count(value);
  // Подпись кнопки считается из применённого фильтра, поэтому одна и та же после выбора,
  // сохранённого отчёта и ссылки.
  const summary = projectSummary(value.project);
  const attrs = value.channel.length + value.kind.length;
  const pinned = ATTR_SECTIONS.flatMap(s =>
    (s.key === 'project' ? expandProjects(draft.project) : draft[s.key])
      .map(v => ({ key: s.key, value: v, text: s.key === 'project' ? projectTitle(v) : `${s.label}: ${v}` })));

  function toggle(key: SourceAttrKey, v: string) {
    setDraft(d => ({ ...d, [key]: d[key].includes(v) ? d[key].filter(x => x !== v) : [...d[key], v] }));
  }

  function toggleProject(id: string) {
    setDraft(d => ({ ...d, project: d.project.includes(id) ? d.project.filter(x => x !== id) : [...d.project, id] }));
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
          title={summary?.full}
          className={`flex min-w-0 max-w-full items-center gap-2 px-3 py-1.5 border rounded-lg text-sm transition-colors ${
            selected > 0
              ? 'border-[var(--color-accent)] text-[var(--color-accent)]'
              : 'border-[var(--color-border)] hover:border-[var(--color-border-focus)] text-[var(--color-text)]'
          }`}
        >
          <FolderKanban size={14} className="shrink-0" />
          {summary ? (
            <span className="flex min-w-0 whitespace-nowrap">
              <span className="truncate max-w-[200px] sm:max-w-[260px]">{summary.main}</span>
              <span className="shrink-0 whitespace-pre">{summary.more}{attrs > 0 ? ` · тип/вид: ${attrs}` : ''}</span>
            </span>
          ) : (
            <span className="whitespace-nowrap">{selected > 0 ? `Проекты: ${selected}` : 'Все проекты'}</span>
          )}
          <ChevronDown size={14} className="shrink-0 text-[var(--color-text-muted)]" />
        </button>
      }
    >
      <div className="flex items-center justify-between px-3 py-2 border-b border-[var(--color-border)] flex-shrink-0">
        <span className="text-sm font-medium text-[var(--color-text)]">Проекты</span>
        {count(draft) > 0 && (
          <button onClick={() => setDraft(NONE)} className="text-xs text-[var(--color-accent)] hover:underline">Очистить</button>
        )}
      </div>
      {pinned.length > 0 && (
        // Вне прокрутки списка: выбранное на виду и при поиске.
        <ul aria-label="Выбрано" className="max-h-[min(112px,20dvh)] overflow-y-auto py-1 border-b border-[var(--color-border)] flex-shrink-0">
          {pinned.map(p => (
            <li key={`${p.key}:${p.value}`} className="flex items-center gap-2 pl-3 pr-2 min-h-11 sm:min-h-0 sm:py-0.5">
              <span className="min-w-0 flex-1 text-sm break-words text-[var(--color-accent)]">{p.text}</span>
              <button type="button" onClick={() => p.key === 'project' ? toggleProject(p.value) : toggle(p.key, p.value)} aria-label={`Убрать: ${p.text}`}
                className="tap-target shrink-0 p-0.5 text-[var(--color-text-muted)] hover:text-[var(--color-negative)]">
                <X size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="p-2 border-b border-[var(--color-border)] flex-shrink-0">
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          maxLength={100}
          placeholder={bySources ? 'Проект, сайт, телефон…' : 'Проект, тип, вид…'}
          aria-label={bySources ? 'Поиск по проектам, источникам, сайтам и телефонам, а также по типу и виду' : 'Поиск по проектам, типу и виду'}
          // text-base на мобиле — иначе iOS зумит при фокусе
          className="w-full text-base sm:text-sm border border-[var(--color-border)] rounded-md px-2 py-1.5 bg-[var(--color-bg)] text-[var(--color-text)] outline-none focus:border-[var(--color-accent)]"
        />
      </div>
      <div className="overflow-y-auto flex-1 py-1 max-h-[min(300px,50dvh)] sm:max-h-[300px]">
        {sections.length === 0 && (
          <div role="status" className="px-3 py-4 text-xs break-words text-[var(--color-text-muted)]">
            По запросу «{q}» ничего не нашлось. {bySources ? 'Поиск идёт по проектам, источникам, сайтам и телефонам.' : 'Поиск идёт по проектам, типу и виду.'}
          </div>
        )}
        {sections.map(s => {
          const isOpen = !!q || expanded.has(s.key);
          const picked = draft[s.key].length;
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
              {isOpen && s.key === 'project' && projects.map(({ project, sources }) => (
                <label
                  key={project.value}
                  className="flex items-start gap-1.5 min-h-11 sm:min-h-0 py-3 sm:py-1.5 pl-[30px] pr-2 hover:bg-[var(--color-bg-hover)] cursor-pointer select-none"
                >
                  <input
                    type="checkbox"
                    checked={checked.has(project.value)}
                    onChange={() => toggleProject(project.value)}
                    aria-label={project.label}
                    className="accent-[var(--color-accent)] w-4 h-4 sm:w-3.5 sm:h-3.5 sm:mt-[3px] flex-shrink-0 cursor-pointer"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm break-words text-[var(--color-text)]"><Highlight text={project.label} query={q} /></span>
                    <MatchedSources names={sources} query={q} />
                  </span>
                </label>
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
        <button onClick={() => { onChange({ ...draft, project: applyProjects(value.project, draft.project) }); setOpen(false); }} className="px-4 min-h-11 sm:min-h-0 sm:py-1.5 text-sm bg-[var(--color-accent)] text-[var(--color-text-inverse)] rounded-lg hover:opacity-90 transition-opacity">Применить</button>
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
          <button type="button" onClick={() => onChange({ ...value, [c.key]: c.key === 'project'
              ? applyProjects(value.project, expandProjects(value.project).filter(x => x !== c.value))
              : value[c.key].filter(x => x !== c.value) })}
            aria-label={`Убрать: ${c.text}`}
            className="tap-target shrink-0 rounded-full p-0.5 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-negative)]">
            <X size={12} />
          </button>
        </span>
      ))}
    </div>
  );
}

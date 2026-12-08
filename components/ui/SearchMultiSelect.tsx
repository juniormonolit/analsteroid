'use client';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Minus, Search, X } from 'lucide-react';
import { twMerge } from 'tailwind-merge';
import { Popover } from '@/components/ui/Popover';
import type { SearchSelectOption } from '@/components/ui/SearchSelect';

/**
 * Мультивыбор с поиском (владелец 20.10: «менеджеры должны выбираться галочками, чтобы
 * смотреть сразу несколько, но не весь отдел»). Тот же вид, что у SearchSelect: поиск
 * сверху, строки 44px, Radix Popover. Пустой выбор = «все» (allLabel). Применяется
 * сразу по клику — без «Применить», как и одиночный выбор.
 *
 * Группы (08.12, «Фильтр сделок»: источники по группам страницы «Источники»): если у
 * опций задан group (передавать отсортированными по группам), над блоком — заголовок с
 * галочкой «вся группа» (с учётом поиска: отмечает найденных в группе). Значение — всё
 * тот же плоский список value, группа в нём не хранится.
 */
export function SearchMultiSelect({
  options, value, onChange, allLabel = 'Все', unitLabel = 'выбрано', searchPlaceholder = 'Поиск…',
  className, panelClassName, ariaLabel,
}: {
  options: SearchSelectOption[];
  value: string[];
  onChange: (value: string[]) => void;
  /** Текст кнопки при пустом выборе. */
  allLabel?: string;
  /** «3 менеджера» — подпись при выборе нескольких (число подставляется спереди). */
  unitLabel?: string;
  searchPlaceholder?: string;
  className?: string;
  panelClassName?: string;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  // Свой текущий набор: родитель обычно хранит выбор в адресной строке, и её обновление
  // асинхронно — два быстрых клика считали бы от старого value и затирали друг друга
  // (поймано 20.10: отметил двоих — осталась одна). Синхронизируемся с value извне.
  const [sel, setSel] = useState<string[]>(value);
  const selRef = useRef(sel);
  const valueKey = value.join(',');
  // Сверяемся по содержимому, не по ссылке: массив из адресной строки — новый на каждый рендер.
  useEffect(() => { setSel(value); selRef.current = value; }, [valueKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const selected = useMemo(() => new Set(sel), [sel]);
  const commit = (next: string[]) => { selRef.current = next; setSel(next); onChange(next); };
  const items = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return needle ? options.filter(o => `${o.label} ${o.hint ?? ''} ${o.group ?? ''}`.toLowerCase().includes(needle)) : options;
  }, [options, q]);

  const toggleMany = (vals: string[], on: boolean) => {
    const next = new Set(selRef.current);
    for (const v of vals) { if (on) next.add(v); else next.delete(v); }
    commit(options.map(o => o.value).filter(x => next.has(x)));
  };
  // Найденные пункты по группам — для галочки заголовка.
  const groupItems = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const o of items) if (o.group) m.set(o.group, [...(m.get(o.group) ?? []), o.value]);
    return m;
  }, [items]);

  const toggle = (v: string) => {
    const next = new Set(selRef.current);
    if (next.has(v)) next.delete(v); else next.add(v);
    commit(options.map(o => o.value).filter(x => next.has(x)));
  };
  const one = sel.length === 1 ? options.find(o => o.value === sel[0]) : null;
  const buttonText = sel.length === 0 ? allLabel : one ? one.label : `${sel.length} ${unitLabel}`;

  return (
    <Popover
      open={open}
      onOpenChange={o => { setOpen(o); if (o) setQ(''); }}
      className={twMerge('w-[320px] max-w-[calc(100vw-16px)] p-0', panelClassName)}
      trigger={
        <button type="button" aria-label={ariaLabel} aria-haspopup="listbox" aria-expanded={open}
          className={twMerge('flex min-h-11 min-w-0 items-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 text-left text-base text-[var(--color-text)] hover:bg-[var(--color-bg-hover)] sm:text-sm', className)}>
          <span className="min-w-0 flex-1 truncate">{buttonText}</span>
          <ChevronDown size={14} className="shrink-0 opacity-70" />
        </button>
      }
    >
      <div className="flex flex-col">
        <label className="flex items-center gap-2 border-b border-[var(--color-border)] px-3">
          <Search size={14} className="shrink-0 text-[var(--color-text-muted)]" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder={searchPlaceholder} autoFocus
            className="min-h-11 min-w-0 flex-1 bg-transparent text-[16px] text-[var(--color-text)] outline-none sm:text-sm" />
          {q && (
            <button type="button" onClick={() => setQ('')} aria-label="Очистить поиск" className="tap-target text-[var(--color-text-muted)]">
              <X size={14} />
            </button>
          )}
        </label>
        <div className="flex items-center justify-between gap-2 border-b border-[var(--color-border)] px-3 py-1 text-xs">
          <button type="button" className="min-h-9 text-[var(--color-accent)] hover:underline disabled:opacity-40" disabled={!items.length}
            onClick={() => commit(options.map(o => o.value).filter(v => selected.has(v) || items.some(i => i.value === v)))}>
            {q ? 'Отметить найденных' : 'Отметить всех'}
          </button>
          <button type="button" className="min-h-9 text-[var(--color-text-muted)] hover:underline disabled:opacity-40" disabled={!sel.length}
            onClick={() => commit([])}>
            Сбросить · {allLabel.toLowerCase()}
          </button>
        </div>
        <div role="listbox" aria-multiselectable className="max-h-[min(60vh,420px)] overflow-y-auto p-1">
          {items.map((o, i) => {
            const on = selected.has(o.value);
            const header = o.group && o.group !== items[i - 1]?.group ? o.group : null;
            const gVals = header ? groupItems.get(header) ?? [] : [];
            const gOn = gVals.filter(v => selected.has(v)).length;
            return (
              <Fragment key={o.value}>
              {header && (
                <button type="button" onClick={() => toggleMany(gVals, gOn < gVals.length)}
                  title={gOn < gVals.length ? 'Отметить всю группу' : 'Снять всю группу'}
                  className="mt-1 flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-[11px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] first:mt-0">
                  <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${gOn > 0 ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'border-[var(--color-border-strong)]'}`}>
                    {gOn === gVals.length ? <Check size={12} /> : gOn > 0 ? <Minus size={12} /> : null}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{header}</span>
                  <span className="shrink-0 font-normal normal-case tracking-normal tabular-nums">{gOn > 0 ? `${gOn} из ${gVals.length}` : gVals.length}</span>
                </button>
              )}
              <button type="button" role="option" aria-selected={on} onClick={() => toggle(o.value)}
                className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]">
                <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${on ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'border-[var(--color-border-strong)]'}`}>
                  {on && <Check size={12} />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{o.label}</span>
                  {o.hint && <span className="block truncate text-[11px] text-[var(--color-text-muted)]">{o.hint}</span>}
                </span>
              </button>
              </Fragment>
            );
          })}
          {items.length === 0 && <div className="px-2 py-3 text-center text-xs text-[var(--color-text-muted)]">Ничего не нашлось</div>}
        </div>
      </div>
    </Popover>
  );
}

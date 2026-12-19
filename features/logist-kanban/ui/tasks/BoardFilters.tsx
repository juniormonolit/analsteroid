'use client';
// Фильтры доски запросов логистам v2 — в адресной строке (useUrlState): проект, логист (вынесен в верхнюю строку —
// LogistPicker), менеджер, статус (колонка),
// период (для «Завершены за период» и вкладки «Сделки»), поиск. Ключи — те, что разбирает движок (parseBoardFilters):
// ?project=1,2&logist=&manager=&status=&from=YYYY-MM-DD&to=&q=. Списки — только SearchMultiSelect (CLAUDE.md, правило 14).
// Панель — как у больших: телефон — нижний лист Modal, компьютер — Popover.
import { useState } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import { useIsMobile } from '@/lib/hooks/useMediaQuery';
import { listParam, stringParam, useUrlState } from '@/lib/hooks/useUrlState';
import { Modal } from '@/components/ui/Modal';
import { Popover } from '@/components/ui/Popover';
import { SearchMultiSelect } from '@/components/ui/SearchMultiSelect';
import { FIELD, Field, PICK } from '@/features/big-deals-kanban/ui/BigFiltersPanel';
import { LOGIST_COLUMNS, type LogistBoardResponse, type LogistColumnKey } from '../../engine/tasks/contract';
import { shortName } from './format';

const BTN = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border px-3 text-sm transition-colors';
export const BTN_IDLE = `${BTN} border-[var(--color-border)] bg-[var(--color-bg-surface)] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]`;
export const BTN_ACTIVE = `${BTN} border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent)]`;

export function useBoardFilters() {
  const [project, setProject] = useUrlState('project', listParam());
  const [logist, setLogist] = useUrlState('logist', listParam());
  const [manager, setManager] = useUrlState('manager', listParam());
  const [status, setStatus] = useUrlState('status', listParam());
  const [from, setFrom] = useUrlState('from', stringParam(''));
  const [to, setTo] = useUrlState('to', stringParam(''));
  const [q, setQ] = useUrlState('q', stringParam(''));
  const sp = new URLSearchParams();
  if (project.length) sp.set('project', project.join(','));
  if (logist.length) sp.set('logist', logist.join(','));
  if (manager.length) sp.set('manager', manager.join(','));
  if (status.length) sp.set('status', status.join(','));
  if (from) sp.set('from', from);
  if (to) sp.set('to', to);
  if (q) sp.set('q', q);
  // Логист — не в панели, а в верхней строке (владелец 17.12: «самый важный»), в счётчик панели не входит.
  const panelActive = [project.length, manager.length, status.length, from || to].filter(Boolean).length;
  const resetPanel = () => { setProject([]); setManager([]); setStatus([]); setFrom(''); setTo(''); };
  return {
    project, setProject, logist, setLogist, manager, setManager, status, setStatus, from, setFrom, to, setTo, q, setQ,
    panelActive, anyActive: panelActive > 0 || !!q || logist.length > 0, resetPanel, resetAll: () => { resetPanel(); setLogist([]); setQ(''); },
    queryString: sp.toString(),
  };
}
export type BoardFilterState = ReturnType<typeof useBoardFilters>;

type Options = LogistBoardResponse['options'] | undefined;
const STATUS_OPTIONS = LOGIST_COLUMNS.map(c => ({ value: c.key, label: c.title }));
const SECTION_HINT: Record<string, string> = { own: 'свои задачи', debt: 'дебиторка', couriers: 'курьеры', correction: 'коррекция' };

function PanelBody({ s, options, period, onDone }: { s: BoardFilterState; options: Options; period: { from: string; to: string } | null; onDone?: () => void }) {
  const o = options;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
        <Field label="Проект">
          <SearchMultiSelect ariaLabel="Проект" allLabel="Все проекты" unitLabel="проектов" searchPlaceholder="Поиск проекта" className={PICK}
            options={(o?.projects ?? []).map(p => ({ value: String(p.id), label: p.name, hint: p.section && p.section !== 'request' ? SECTION_HINT[p.section] : p.region }))}
            value={s.project} onChange={s.setProject} />
        </Field>
        <Field label="Статус запроса">
          <SearchMultiSelect ariaLabel="Статус" allLabel="Любой" unitLabel="статусов" className={PICK}
            options={STATUS_OPTIONS} value={s.status} onChange={v => s.setStatus(v as LogistColumnKey[])} />
        </Field>
        <Field label="Менеджер (запросы)">
          <SearchMultiSelect ariaLabel="Менеджер" allLabel="Все менеджеры" unitLabel="менеджеров" searchPlaceholder="Поиск менеджера" className={PICK}
            options={(o?.managers ?? []).map(p => ({ value: p.id, label: p.name }))} value={s.manager} onChange={s.setManager} />
        </Field>
      </div>
      <Field label="Период — для плиток, «Завершены» и вкладки «Сделки»">
        <div className="grid min-w-0 grid-cols-2 gap-2">
          <input type="date" value={s.from} max={s.to || undefined} onChange={e => s.setFrom(e.target.value)} aria-label="Период с"
            className={`${FIELD} ${s.from ? 'border-[var(--color-accent)]' : ''}`} />
          <input type="date" value={s.to} min={s.from || undefined} onChange={e => s.setTo(e.target.value)} aria-label="Период по"
            className={`${FIELD} ${s.to ? 'border-[var(--color-accent)]' : ''}`} />
        </div>
        {!s.from && !s.to && period && <span className="text-[11.5px] text-[var(--color-text-muted)]">Сейчас: последние 7 дней ({ru(period.from)}–{ru(period.to)})</span>}
      </Field>
      <div className="flex min-w-0 flex-wrap justify-between gap-2">
        {s.panelActive > 0 ? (
          <button type="button" onClick={s.resetPanel} className="min-h-11 rounded-lg px-3 text-sm text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]">Сбросить фильтры</button>
        ) : <span />}
        {onDone && <button type="button" onClick={onDone} className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 text-sm text-[var(--color-text-inverse)]">Готово</button>}
      </div>
    </div>
  );
}

const ru = (ymd: string) => ymd.slice(0, 10).split('-').reverse().join('.');
/** «12.12–19.12» (год — только если период не в текущем году); один день — «19.12». Подпись периода на доске (аудит 1.3). */
export function periodShort(p: { from: string; to: string } | null): string | null {
  if (!p?.from || !p.to) return null;
  const y = String(new Date().getFullYear());
  const d = (ymd: string) => { const [yy, mm, dd] = ymd.slice(0, 10).split('-'); return yy === y ? `${dd}.${mm}` : `${dd}.${mm}.${yy.slice(2)}`; };
  return p.from.slice(0, 10) === p.to.slice(0, 10) ? d(p.from) : `${d(p.from)}–${d(p.to)}`;
}

export function FiltersButton({ s, options, period }: { s: BoardFilterState; options: Options; period: { from: string; to: string } | null }) {
  const [open, setOpen] = useState(false);
  const isMobile = useIsMobile();
  // Период виден на самой кнопке всегда (аудит 1.3): от него зависят плитки, «Сделаны», «Завершены» и «Сделки».
  const per = periodShort(period) ?? (s.from || s.to ? periodShort({ from: s.from || s.to, to: s.to || s.from }) : null);
  const trigger = (
    <button type="button" onClick={isMobile ? () => setOpen(true) : undefined} className={s.panelActive ? BTN_ACTIVE : BTN_IDLE}
      aria-label={`Фильтры${per ? `, период ${per}` : ''}`} title="Проект, статус, менеджер, период (для плиток, «Сделаны», «Завершены» и вкладки «Сделки»)">
      <SlidersHorizontal size={16} aria-hidden /> <span>Фильтры</span>{s.panelActive ? <span className="tabular-nums">{s.panelActive}</span> : null}
      {per && <span className="hidden border-l border-current/25 pl-1.5 sm:inline text-[13px] font-normal tabular-nums opacity-80">за {per}</span>}
    </button>
  );
  if (isMobile) {
    return (
      <>
        {trigger}
        <Modal open={open} onOpenChange={setOpen} title="Фильтры" desktopWidth="sm:max-w-md">
          <PanelBody s={s} options={options} period={period} onDone={() => setOpen(false)} />
        </Modal>
      </>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen} align="start" className="w-[560px] max-w-[calc(100vw-16px)] p-3" trigger={trigger}>
      <div className="max-h-[75dvh] overflow-y-auto overflow-x-hidden"><PanelBody s={s} options={options} period={period} /></div>
    </Popover>
  );
}

/** Фильтр «Логист» — в верхней строке доски, рядом с поиском (владелец 17.12). По умолчанию — все логисты; ?logist= в URL;
 *  сервер применяет ко всем колонкам и плиткам (у не-запросов — логист по правилу колонки). */
export function LogistPicker({ s, options, className = '' }: { s: BoardFilterState; options: Options; className?: string }) {
  return (
    <SearchMultiSelect ariaLabel="Логист" allLabel="Все логисты" unitLabel="логистов" searchPlaceholder="Поиск логиста"
      className={`min-h-11 ${s.logist.length ? 'border-[var(--color-accent)]' : ''} ${className}`}
      options={(options?.logists ?? []).map(p => ({ value: p.id, label: p.name }))} value={s.logist} onChange={s.setLogist} />
  );
}

/** Включённые фильтры чипами — видно, что доска сужена. */
export function ActiveChips({ s, options }: { s: BoardFilterState; options: Options }) {
  const chips: { key: string; label: string; clear: () => void }[] = [];
  const many = (xs: string[]) => (xs.length > 2 ? `${xs.slice(0, 2).join(', ')} +${xs.length - 2}` : xs.join(', '));
  const person = (list: { id: string; name: string }[] | undefined, id: string) => shortName(list?.find(p => p.id === id)?.name ?? `id ${id}`);
  if (s.project.length) chips.push({ key: 'p', label: `Проект: ${many(s.project.map(id => options?.projects.find(p => String(p.id) === id)?.name ?? `#${id}`))}`, clear: () => s.setProject([]) });
  if (s.status.length) chips.push({ key: 's', label: `Статус: ${many(s.status.map(k => LOGIST_COLUMNS.find(c => c.key === k)?.title ?? k))}`, clear: () => s.setStatus([]) });
  if (s.manager.length) chips.push({ key: 'm', label: `Менеджер: ${many(s.manager.map(id => person(options?.managers, id)))}`, clear: () => s.setManager([]) });
  if (s.from || s.to) chips.push({ key: 'per', label: `Период ${s.from ? `с ${ru(s.from)}` : ''} ${s.to ? `по ${ru(s.to)}` : ''}`.trim(), clear: () => { s.setFrom(''); s.setTo(''); } });
  if (!chips.length) return null;
  return (
    <div className="flex min-w-0 flex-wrap gap-1.5" aria-label="Включённые фильтры">
      {chips.map(c => (
        <span key={c.key} className="inline-flex min-h-8 max-w-full items-center gap-1 rounded-full border border-[var(--color-accent)] bg-[var(--color-accent-soft)] pl-3 pr-1 text-xs text-[var(--color-accent)]">
          <span className="min-w-0 truncate">{c.label}</span>
          <button type="button" onClick={c.clear} aria-label={`Убрать: ${c.label}`} className="tap-target rounded-full p-1 hover:bg-[var(--color-bg-hover)]"><X size={12} /></button>
        </span>
      ))}
    </div>
  );
}

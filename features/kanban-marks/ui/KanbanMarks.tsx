'use client';
// «Недавние» и «Избранное» доски (16.12): кнопка в тулбаре доски, панель со списками и звёздочка в шапке окна задачи.
// Общий компонент больших чеков и повторки: строку (заголовок, сумма, колонка/статус) доска даёт функцией resolve из
// своих загруженных карточек; нет карточки на доске — строка серая с сохранённым заголовком.
// Компьютер (lg+): кнопка открывает/сворачивает панель справа от доски (состояние помним). Телефон и планшет — Modal
// (на телефоне bottom-sheet). Свёрнутые секции помним. Правила адаптивности: 375 / 768, тач — tap-target, min-h-11.
import { useEffect, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, Clock, Star, X } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { useMediaQuery } from '@/lib/hooks/useMediaQuery';
import { whenLabel, type MarksBoard, type TaskMark } from '../engine/core';
import { useKanbanMarks } from './useKanbanMarks';

export interface MarkRow {
  title: string;
  /** Вторая строка: клиент / менеджер. */
  sub?: string | null;
  amount?: string | null;
  chip?: { label: string; color?: string | null } | null;
}

type Marks = ReturnType<typeof useKanbanMarks>;

function usePersisted(key: string, initial: boolean): [boolean, (v: boolean) => void] {
  const [v, setV] = useState(initial);
  useEffect(() => { try { const s = localStorage.getItem(key); if (s === '1' || s === '0') setV(s === '1'); } catch { /* приватный режим */ } }, [key]);
  return [v, (x: boolean) => { setV(x); try { localStorage.setItem(key, x ? '1' : '0'); } catch { /* приватный режим */ } }];
}

function Row({ m, row, active, star, onOpen, onToggleFav }: {
  m: TaskMark; row: MarkRow | null; active: boolean; star: boolean; onOpen: () => void; onToggleFav: () => void;
}) {
  const gone = !row;
  const title = row?.title ?? m.title ?? `Задача № ${m.taskId}`;
  return (
    <li className={`group flex min-w-0 items-stretch rounded-lg ${active ? 'bg-[var(--color-accent-soft)]' : 'hover:bg-[var(--color-bg-hover)]'}`}>
      <button type="button" onClick={onOpen} title={gone ? 'Карточки сейчас нет на доске (закрыта, отфильтрована или не в вашей зоне)' : 'Открыть окно задачи'}
        className={`flex min-h-11 min-w-0 flex-1 flex-col justify-center gap-0.5 px-2 py-1.5 text-left ${gone ? 'opacity-60' : ''}`}>
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--color-text)]">{title}</span>
          {row?.amount && <span className="shrink-0 text-[12px] tabular-nums text-[var(--color-text-secondary)]">{row.amount}</span>}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-[var(--color-text-muted)]">
          {gone ? <span className="shrink-0 rounded bg-[var(--color-bg-hover)] px-1.5">нет на доске</span>
            : row.chip && (
              <span className="inline-flex max-w-[60%] shrink-0 items-center gap-1 rounded border border-[var(--color-border)] px-1.5">
                {row.chip.color && <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: row.chip.color }} />}
                <span className="truncate">{row.chip.label}</span>
              </span>
            )}
          {row?.sub && <span className="min-w-0 truncate">{row.sub}</span>}
          {m.openedAt && <span className="ml-auto shrink-0 tabular-nums">{whenLabel(m.openedAt)}</span>}
        </span>
      </button>
      <button type="button" onClick={onToggleFav} aria-pressed={star} aria-label={star ? 'Убрать из избранного' : 'В избранное'}
        title={star ? 'Убрать из избранного' : 'В избранное'}
        className={`tap-target flex w-9 shrink-0 items-center justify-center rounded-lg ${star ? 'text-[var(--color-warning)]' : 'hover-reveal text-[var(--color-text-muted)]'} hover:text-[var(--color-warning)]`}>
        <Star size={15} fill={star ? 'currentColor' : 'none'} aria-hidden />
      </button>
    </li>
  );
}

function Section({ id, board, title, count, children, empty }: { id: string; board: MarksBoard; title: string; count: number; children: ReactNode; empty: string }) {
  const [open, setOpen] = usePersisted(`kanban-marks:${board}:sec:${id}`, true);
  return (
    <section className="flex min-w-0 flex-col gap-1">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
        className="flex min-h-11 items-center gap-1.5 rounded-md px-1 text-left text-[12px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)] hover:text-[var(--color-text)] sm:min-h-9">
        {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
        {title}<span className="tabular-nums font-normal">· {count}</span>
      </button>
      {open && (count ? <ul className="flex min-w-0 flex-col gap-0.5">{children}</ul> : <p className="px-2 pb-1 text-[12.5px] text-[var(--color-text-muted)]">{empty}</p>)}
    </section>
  );
}

function PanelBody({ board, marks, resolve, openId, onOpen }: {
  board: MarksBoard; marks: Marks; resolve: (id: number) => MarkRow | null; openId: number | null; onOpen: (id: number) => void;
}) {
  const [err, setErr] = useState<string | null>(null);
  const toggle = (m: TaskMark, row: MarkRow | null) => {
    setErr(null);
    marks.mark(m.favoriteAt ? 'unfav' : 'fav', m.taskId, row?.title ?? m.title).catch(e => setErr(e instanceof Error ? e.message : String(e)));
  };
  const rows = (list: TaskMark[], star: boolean) => list.map(m => {
    const row = resolve(m.taskId);
    return <Row key={m.taskId} m={m} row={row} active={openId === m.taskId} star={star} onOpen={() => onOpen(m.taskId)} onToggleFav={() => toggle(m, row)} />;
  });
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {marks.error && <p className="text-[12.5px] text-[var(--color-negative)]">{marks.error}</p>}
      {err && <p role="alert" className="text-[12.5px] text-[var(--color-negative)]">{err}</p>}
      <Section id="fav" board={board} title="Избранное" count={marks.favorites.length} empty="Нажмите ☆ в шапке окна задачи — она появится здесь.">
        {rows(marks.favorites, true)}
      </Section>
      <Section id="recent" board={board} title="Недавние" count={marks.recent.length} empty={marks.loading ? 'Загружаю…' : 'Здесь будут задачи, которые вы открывали.'}>
        {rows(marks.recent, false)}
      </Section>
    </div>
  );
}

/**
 * Кнопка тулбара + панель. Возвращает button (в тулбар доски), side (справа от доски на компьютере; null — свёрнута
 * или не компьютер) и overlay — окно для телефона/планшета (в overlays страницы, один раз).
 */
export function useKanbanMarksPanel(o: {
  board: MarksBoard; marks: Marks; resolve: (id: number) => MarkRow | null; openId: number | null; onOpen: (id: number) => void;
}): { button: ReactNode; side: ReactNode | null; overlay: ReactNode } {
  const wide = useMediaQuery('(min-width: 1024px)');
  const [docked, setDocked] = usePersisted(`kanban-marks:${o.board}:open`, false);
  const [sheet, setSheet] = useState(false);
  const favN = o.marks.favorites.length;
  const pressed = wide ? docked : sheet;
  const open = (id: number) => { setSheet(false); o.onOpen(id); };
  const body = <PanelBody board={o.board} marks={o.marks} resolve={o.resolve} openId={o.openId} onOpen={open} />;
  const button = (
    <>
      <button type="button" aria-pressed={pressed} onClick={() => (wide ? setDocked(!docked) : setSheet(true))}
        title="Недавние и избранные задачи этой доски"
        className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-sm ${pressed ? 'border-[var(--color-accent)] bg-[var(--color-accent-soft)] text-[var(--color-accent)]' : 'border-[var(--color-border)] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`}>
        <Clock size={16} aria-hidden /><span className="hidden min-[900px]:inline">Недавние</span>
        {favN > 0 && <span className="inline-flex items-center gap-0.5 tabular-nums"><Star size={12} fill="currentColor" className="text-[var(--color-warning)]" aria-hidden />{favN}</span>}
        <span className="sr-only">Недавние и избранное</span>
      </button>
    </>
  );
  // Окно — отдельно и один раз (кнопку тулбар рисует дважды: телефонный ряд и ряд sm+).
  const overlay = !wide ? <Modal open={sheet} onOpenChange={setSheet} title="Недавние и избранное" desktopWidth="sm:max-w-md">{body}</Modal> : null;
  const side = wide && docked ? (
    <aside aria-label="Недавние и избранное" className="flex min-h-0 w-72 shrink-0 flex-col gap-2 overflow-y-auto overflow-x-hidden border-l border-[var(--color-border)] bg-[var(--color-bg-surface)] p-3">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-[var(--color-text)]">Недавние и избранное</h2>
        <button type="button" onClick={() => setDocked(false)} aria-label="Свернуть панель" title="Свернуть"
          className="tap-target rounded p-1 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text)]"><X size={15} /></button>
      </div>
      {body}
    </aside>
  ) : null;
  return { button, side, overlay };
}

/** Звёздочка в шапке окна задачи: в избранное / убрать. */
export function FavoriteStar({ marks, taskId, title }: { marks: Marks; taskId: number; title: string }) {
  const on = marks.isFavorite(taskId);
  const [err, setErr] = useState<string | null>(null);
  return (
    <button type="button" aria-pressed={on} aria-label={on ? 'Убрать из избранного' : 'В избранное'}
      title={err ?? (on ? 'В избранном — нажмите, чтобы убрать' : 'В избранное: задача будет под рукой в «Недавних» доски')}
      onClick={() => { setErr(null); marks.mark(on ? 'unfav' : 'fav', taskId, title).catch(e => setErr(e instanceof Error ? e.message : String(e))); }}
      className={`inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md hover:bg-[var(--color-bg-hover)] sm:min-h-9 sm:min-w-9 ${err ? 'text-[var(--color-negative)]' : on ? 'text-[var(--color-warning)]' : 'text-[var(--color-text-muted)]'}`}>
      <Star size={17} fill={on ? 'currentColor' : 'none'} aria-hidden />
    </button>
  );
}

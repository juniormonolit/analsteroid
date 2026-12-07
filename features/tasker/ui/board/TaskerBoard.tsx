'use client';
// Доска Задачника: Новая · В работе · Завершена · На замере · Вырос · Не вырос (правки собрания 23.11:
// «Ждёт контроля» убрана — РОП закрывает сам; «Итог» разделён по знаку результата).
// Перетаскивание (нативный HTML5, как в канбане больших чеков) — только мышью. Куда можно — moveTargets():
// между «Новая»/«В работе»; из «Завершена»/«На замере» обратно в «В работе», пока нет вердикта (откат
// ошибочного завершения). Бросок в «Завершена» открывает карточку: завершение требует «Что сделано».
// Телефон (<sm): одна колонка за раз + переключатель-чипы с переносом строки (CLAUDE.md, правило 12,
// вариант flex-wrap — без горизонтальной ленты); статус там меняется кнопками в карточке задачи.
// sm+: горизонтальная лента колонок с затуханием у краёв, когда правда есть что скроллить.
// layout='days' (собрание 30.11, п.1) — доска исполнителя «Новые / На сегодня / На завтра / Выполнено»: колонки по дню
// слота/срока, задачи переходят сами; перетащить можно только в «Выполнено» (открывает карточку — закрытие с отчётом).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TaskerTask } from '../../types';
import { ChevronDown } from 'lucide-react';
import {
  BOARD_COLUMNS, BOARD_COLUMN_LABELS, DAY_COLOR, DAY_COLUMNS, DAY_COLUMN_LABELS, OPTIONAL_COLUMNS, STATUS_COLOR, boardColumn, dayColumn, dayOrder,
  executorOf, moveTargets, shortName, type BoardColumn, type DayColumn, type MoveTarget,
} from '../shared/format';

export type BoardLayout = 'days' | 'status';
type Col = BoardColumn | DayColumn;

const DAY_HINT: Record<DayColumn, string> = {
  d_new: 'Поставлено, работа не на сегодня и не на завтра',
  d_today: 'Работа сегодня; наверху — просроченные',
  d_tomorrow: 'Работа завтра',
  d_rework: 'РОП вернул с комментарием — доделать и сдать заново',
  d_review: 'Исполнитель сдал задачу — РОП принимает (→ «Выполнено») или возвращает на доработку',
  d_done: 'Закрыто с отчётом (задачи с контролем — принятые) — дальше автозамер',
};
import { TaskCard } from '../shared/TaskCard';

const HINT: Record<BoardColumn, string> = {
  new: 'Поставлена, ещё не начата',
  in_progress: 'РОП или тренер работает с менеджером',
  rework: 'РОП вернул с комментарием — доделать и сдать заново',
  review: 'Исполнитель сдал задачу — РОП принимает (→ «Завершена») или возвращает на доработку',
  done: 'Закрыта с результатом «Что сделано»',
  measuring: 'Ждёт контрольной даты — потом автозамер',
  grown: 'Автозамер: показатель вырос',
  not_grown: 'Автозамер: без роста или мало данных',
};

/** Группы колонки по исполнителю: от GROUP_FROM карточек и если исполнителей больше одного; иначе — одна группа без заголовка. */
const GROUP_FROM = 6;
function groupsOf(list: TaskerTask[]): { key: string; label: string | null; tasks: TaskerTask[] }[] {
  const m = new Map<string, { label: string; tasks: TaskerTask[] }>();
  for (const t of list) {
    const ex = executorOf(t);
    const key = ex ? `${ex.role === 'менеджер' ? 'self' : ex.person.id}` : 'none';
    const label = !ex ? 'Без исполнителя' : ex.role === 'менеджер' ? 'Ведут сами менеджеры' : `${ex.role ? `${ex.role} ` : ''}${shortName(ex.person.name)}`;
    if (!m.has(key)) m.set(key, { label, tasks: [] });
    m.get(key)!.tasks.push(t);
  }
  if (list.length < GROUP_FROM || m.size < 2) return [{ key: 'all', label: null, tasks: list }];
  return [...m.entries()].map(([key, g]) => ({ key, ...g })).sort((a, b) => b.tasks.length - a.tasks.length || a.label.localeCompare(b.label, 'ru'));
}

export function TaskerBoard({ tasks, dragEnabled, onOpen, onMove, layout = 'status' }: {
  tasks: TaskerTask[];
  dragEnabled: boolean;
  onOpen: (t: TaskerTask) => void;
  onMove: (t: TaskerTask, s: MoveTarget) => void;
  layout?: BoardLayout;
}) {
  const days = layout === 'days';
  const ALL_COLS: Col[] = days ? DAY_COLUMNS : BOARD_COLUMNS;
  const colOfT = (t: TaskerTask): Col => (days ? dayColumn(t) : boardColumn(t));
  // «Ждёт контроля» — только когда в ней есть задачи (у большинства задач Задачника её нет).
  const COLS = ALL_COLS.filter(c => !OPTIONAL_COLUMNS.has(c) || tasks.some(t => colOfT(t) === c));
  const LABEL = (c: Col) => (days ? DAY_COLUMN_LABELS[c as DayColumn] : BOARD_COLUMN_LABELS[c as BoardColumn]);
  const COLOR = (c: Col) => (days ? DAY_COLOR[c as DayColumn] : STATUS_COLOR[c as BoardColumn]);
  const HINT_OF = (c: Col) => (days ? DAY_HINT[c as DayColumn] : HINT[c as BoardColumn]);
  const colOf = useCallback((t: TaskerTask): Col => (days ? dayColumn(t) : boardColumn(t)), [days]);
  const byStatus = useMemo(() => {
    const m = new Map<Col, TaskerTask[]>(COLS.map(s => [s, []]));
    for (const t of tasks) m.get(colOf(t))?.push(t);
    for (const [c, list] of m) {
      if (!days) list.sort((a, b) => a.deadline.localeCompare(b.deadline));
      else if (c === 'd_done') list.sort((a, b) => Number(!!b.noReport) - Number(!!a.noReport) || (b.closedAt ?? b.deadline).localeCompare(a.closedAt ?? a.deadline));
      else list.sort(dayOrder);
    }
    return m;
    // COLS зависит только от days.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasks, days, colOf]);

  const [drag, setDrag] = useState<TaskerTask | null>(null);
  const [over, setOver] = useState<Col | null>(null);
  // Колонка, показанная на телефоне. По умолчанию — «На сегодня» (доска по дням) / первая непустая из рабочих.
  const [phoneColPick, setPhoneCol] = useState<Col | null>(null);
  const phoneCol = phoneColPick && COLS.includes(phoneColPick) ? phoneColPick : null;
  const shownPhone: Col = phoneCol ?? (days && (byStatus.get('d_today')?.length ?? 0) > 0 ? 'd_today' : COLS.find(s => (byStatus.get(s)?.length ?? 0) > 0) ?? COLS[0]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setEdges({ left: el.scrollLeft > 4, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4 });
  }, []);
  useEffect(() => {
    measure();
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure, tasks]);

  // Лента чипов (телефон): затухание по краям и автоскролл к активному статусу.
  const chipsRef = useRef<HTMLDivElement>(null);
  const [chipEdges, setChipEdges] = useState({ left: false, right: false });
  const measureChips = useCallback(() => {
    const el = chipsRef.current;
    if (!el) return;
    setChipEdges({ left: el.scrollLeft > 4, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4 });
  }, []);
  const firstChipScroll = useRef(true);
  useEffect(() => {
    const el = chipsRef.current;
    if (!el) return;
    el.querySelector<HTMLElement>(`[data-tab-key="${shownPhone}"]`)?.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: firstChipScroll.current ? 'auto' : 'smooth' });
    firstChipScroll.current = false;
    measureChips();
  }, [shownPhone, measureChips]);

  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggleGroup = (k: string) => setCollapsed(prev => { const n = new Set(prev); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  const canDrop = (s: Col) => !!drag && (days
    ? s === 'd_done' && colOf(drag) !== 'd_done' && moveTargets(drag).includes('done')
    : (moveTargets(drag) as Col[]).includes(s));

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2 px-4 pb-4 pt-3 sm:min-h-0 sm:px-6">
      {/* Переключатель колонок — только телефон: одна лента вместо трёх рядов чипов (аудит 23.11, п.30).
          CLAUDE.md, правило 12: min-w-0 у родителя, затухание у края, scrollbar-none, автоскролл к активной. */}
      <div className="relative min-w-0 sm:hidden">
        <div ref={chipsRef} onScroll={measureChips} className="scrollbar-none flex min-w-0 gap-1.5 overflow-x-auto" role="tablist" aria-label="Статус">
          {COLS.map(s => {
            const on = s === shownPhone;
            return (
              <button key={s} type="button" role="tab" aria-selected={on} data-tab-key={s} onClick={() => setPhoneCol(s)}
                className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm ${on ? 'border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent)]' : 'border-[var(--color-border)] text-[var(--color-text)]'}`}>
                <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: COLOR(s) }} />
                {LABEL(s)}<span className="tabular-nums opacity-70">{byStatus.get(s)?.length ?? 0}</span>
              </button>
            );
          })}
        </div>
        {chipEdges.left && <div aria-hidden className="pointer-events-none absolute inset-y-0 left-0 w-6 bg-gradient-to-r from-[var(--color-bg)] to-transparent" />}
        {chipEdges.right && <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-gradient-to-l from-[var(--color-bg)] to-transparent" />}
      </div>

      <div className="relative min-w-0 flex-1 sm:min-h-0">
        <div ref={scrollRef} onScroll={measure} className="scroll-x h-full">
          <div className="flex h-full min-w-0 items-stretch gap-2.5">
            {COLS.map(s => {
              // Ширина (правка владельца 24.11): занятые колонки делят свободное место (min 300, max 460), пустые — узкая полоса.
              // Потолок 460 — ВСЕГДА (владелец 25.11 на скрине одной занятой колонки «Новые» с карточками по 4 в ряд:
              // «а хули в строчку»): без него колонка растягивалась на весь экран и карточки шли строкой, не столбиком.
              const list = byStatus.get(s) ?? [];
              const dropOk = canDrop(s);
              const dim = !!drag && !dropOk && s !== colOf(drag);
              // Пустая колонка на sm+ — узкая полоса с названием и нулём (во время перетаскивания, если сюда можно, раскрывается).
              const slim = list.length === 0 && !(drag && dropOk);
              return (
                <section key={s} data-column={s} aria-label={LABEL(s)}
                  onDragOver={e => { if (dropOk) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (over !== s) setOver(s); } }}
                  onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(o => (o === s ? null : o)); }}
                  onDrop={e => { e.preventDefault(); const c = drag; setDrag(null); setOver(null); if (!c || !dropOk) return; if (s === 'done' || s === 'd_done') onOpen(c); else onMove(c, s as MoveTarget); }}
                  className={`${s === shownPhone ? 'flex' : 'hidden'} w-full min-w-0 shrink-0 flex-col overflow-hidden rounded-xl bg-[var(--color-bg-surface)] transition-opacity sm:flex sm:h-full ${slim ? 'sm:w-12' : 'sm:min-w-[300px] sm:max-w-[460px] sm:flex-1'} ${dim ? 'opacity-40' : ''} ${over === s ? 'ring-2 ring-[var(--color-accent)]' : ''}`}>
                  {slim && (
                    <div className="hidden h-full flex-col items-center gap-2 py-3 sm:flex" title={`${LABEL(s)}: пусто · ${HINT_OF(s)}`}>
                      <span aria-hidden className="h-[3px] w-4 shrink-0 rounded-full" style={{ background: COLOR(s) }} />
                      <span className="text-xs tabular-nums text-[var(--color-text-muted)]">0</span>
                      <span className="text-sm font-semibold text-[var(--color-text-secondary)] [writing-mode:vertical-rl]">{LABEL(s)}</span>
                    </div>
                  )}
                  <div className={`${slim ? 'flex sm:hidden' : 'flex'} min-h-0 flex-1 flex-col`}>
                  <header className="flex shrink-0 items-center gap-2 px-3 pb-1 pt-2.5" title={HINT_OF(s)}>
                    <span aria-hidden className="h-4 w-[3px] shrink-0 rounded-full" style={{ background: COLOR(s) }} />
                    <h2 className="min-w-0 truncate text-sm font-semibold text-[var(--color-text)]">{LABEL(s)}</h2>
                    <span className="ml-auto shrink-0 text-xs tabular-nums text-[var(--color-text-muted)]">{list.length}</span>
                  </header>
                  <p className="shrink-0 px-3 pb-1 text-[11px] text-[var(--color-text-muted)]">{HINT_OF(s)}</p>
                  <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overflow-x-hidden p-2">
                    {/* Много карточек — подгруппы по исполнителю (сворачиваются); широкая колонка — карточки в 2+ столбца. */}
                    {groupsOf(list).map(g => {
                      const key = `${s}|${g.key}`;
                      const open = !collapsed.has(key);
                      return (
                        <div key={g.key} className="flex min-w-0 flex-col gap-2">
                          {g.label && (
                            <button type="button" onClick={() => toggleGroup(key)} aria-expanded={open}
                              className="flex min-h-9 min-w-0 items-center gap-1.5 rounded-md px-1 text-left text-xs font-semibold text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">
                              <ChevronDown size={14} className={`shrink-0 transition-transform ${open ? '' : '-rotate-90'}`} aria-hidden />
                              <span className="min-w-0 break-words">{g.label}</span>
                              <span className="shrink-0 tabular-nums text-[var(--color-text-muted)]">· {g.tasks.length}</span>
                            </button>
                          )}
                          {open && (
                            <div className="grid min-w-0 gap-2 [grid-template-columns:repeat(auto-fill,minmax(min(100%,280px),1fr))]">
                              {g.tasks.map(t => (
                                <TaskCard key={t.id} task={t} onOpen={onOpen}
                                  draggable={dragEnabled && (days ? colOf(t) !== 'd_done' && moveTargets(t).includes('done') : moveTargets(t).length > 0)}
                                  dragging={drag?.id === t.id}
                                  onDragStart={setDrag}
                                  onDragEnd={() => { setDrag(null); setOver(null); }} />
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {list.length === 0 && <div className="px-1 py-3 text-center text-xs text-[var(--color-text-muted)]">Здесь пока ничего — {HINT_OF(s).toLowerCase()}.</div>}
                  </div>
                  </div>
                </section>
              );
            })}
          </div>
        </div>
        {edges.left && <div aria-hidden className="pointer-events-none absolute inset-y-0 left-0 hidden w-8 bg-gradient-to-r from-[var(--color-bg)] to-transparent sm:block" />}
        {edges.right && <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 hidden w-8 bg-gradient-to-l from-[var(--color-bg)] to-transparent sm:block" />}
      </div>
    </div>
  );
}

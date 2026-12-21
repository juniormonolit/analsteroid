'use client';
// Доска канбана — одна на все разделы (ТЗ 08.12 «единый канбан», этап 2). Generic по сущности T (задача БЧ, задача
// Задачника, заказчик повторки). Поведение — по доскам БЧ и Задачника:
//  • sm+: колонки горизонтальной лентой (`.scroll-x`), затухание у краёв — только когда правда есть что скроллить;
//    пустая колонка — узкая полоса с названием и нулём (во время перетаскивания, если в неё можно, раскрывается);
//  • телефон (< sm): ОДНА колонка + чипы-переключатели колонок (решение владельца 08.12 — для всех трёх досок;
//    правило 12 CLAUDE.md: min-w-0 у родителя ленты, затухание, scrollbar-none, автоскролл к активному чипу);
//  • перетаскивание — только мышью (HTML5), куда можно — dnd.canDrop; свои колонки не перетаскиваются;
//  • свои колонки — отдельной группой справа (пунктир слева, подпись «Свои колонки») + плитка «+ Своя колонка».
//
// API:
//   <KanbanBoard<T, K>
//     columns         — KanbanColumn<T>[]: { key, title, hint?, color, items, count? (по умолчанию items.length),
//                       sum? (строка), menu?, headerExtra?, headerSub?, emptyText?, more? («ещё N — уточните фильтр») };
//     custom?         — { columns: KanbanColumn<T>[] (custom: true ставится сам), onAdd?: () => void, addDisabled?, addHint? };
//     itemKey(t)      — ключ React и DnD; selectKey(t) — ключ выбора (по умолчанию itemKey);
//     renderCard(t, ctx) — карточка; ctx: { column, draggable, dragging, onDragStart, onDragEnd, selected, onSelect };
//     renderItems?(col, items, renderOne) — своя раскладка карточек колонки (Задачник: подгруппы по исполнителю);
//     dnd?            — { enabled, canDrag(t, colKey), canDrop(t, fromKey, toKey), onDrop(t, toKey) };
//     select?         — SelectApi из useSelection (null — режим выключен): галочки + «Выбрать показанные» в шапках;
//     phoneDefault?   — какую колонку показать на телефоне первой (иначе — первую непустую);
//     width           — 'fluid' (занятые делят место, min 300 / max 460, карточки сеткой — Задачник) | 'fixed' (w-72 — БЧ)
//                       | 'wide' (w-80 — повторка: плотная карточка заказчика);
//     ariaLabel       — подпись переключателя колонок на телефоне.
//   Добавлено на этапе 3 (повторка), всё необязательное:
//     groups?         — [{ key, title, hint? }]: на sm+ колонки с col.group = key идут под общей подписью группы
//                       (data-group=key — «Пул · Дозвон · Повторная воронка…»); на телефоне — просто чипы по порядку;
//     jumpTo?         — { key, seq }: перейти к колонке или группе (новый seq — новый переход): sm+ — прокрутка ленты,
//                       телефон — выбрать колонку (у группы — первую непустую);
//     KanbanColumn.after    — что-то в конце списка карточек («Показать ещё · осталось N»);
//     KanbanColumn.footer   — строка под списком, не прокручивается («Итого …»);
//     KanbanColumn.selectable — false: в режиме «Выбрать» без «Выбрать показанные» (колонку выбирать нельзя);
//     KanbanColumn.group    — ключ группы из groups.
//   Добавлено 11.12 (жалоба «не могу карточку из Отказ в Проверено перетащить, всё сдвигается»):
//     onDragAttempt?  — доска без dnd: человек тащит карточку мышью за её пределы (или держит палец на карточке
//                       ~0,5 с) → ({ from, to, toCustom }) — объяснить, как тут делается; сам жест гасится: без этого
//                       мышь выделяла текст всей доски, а браузер автопрокруткой выделения уводил ленту вбок.
//   Во время перетаскивания (dnd) пустые колонки, куда можно бросить, остаются узкими (подсвечиваются), а не
//   раскрываются: раскрытие сдвигало все колонки правее прямо под курсором.
//   />
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AddColumnTile } from './CustomColumns';
import { ColumnHeader, SelectAllButton, type MenuItem } from './ColumnHeader';
import type { SelectApi } from './useSelection';

export interface KanbanColumn<T> {
  key: string;
  title: string;
  hint?: string | null;
  color: string;
  items: T[];
  count?: number;
  sum?: string | null;
  menu?: MenuItem[];
  headerExtra?: ReactNode;
  headerSub?: ReactNode;
  emptyText?: string;
  more?: string | null;
  custom?: boolean;
  after?: ReactNode;
  footer?: ReactNode;
  selectable?: boolean;
  group?: string;
  /** Не сворачивать пустую колонку в узкую полоску (в шапке есть что показать, напр. переключатель периода). */
  keepWide?: boolean;
}

export interface KanbanGroup { key: string; title: string; hint?: string | null }

/** Попытка перетащить карточку на доске без dnd: откуда, куда отпустили (null — не над колонкой), своя ли колонка. */
export interface DragAttempt { from: string; to: string | null; toCustom: boolean }

const DRAG_PX = 24;
const HOLD_MS = 500;

/** Жест «тащу карточку» на доске без перетаскивания. Мышь: нажали на карточке (не на кнопке/ссылке/поле) и вывели курсор
 *  за её пределы (дальше DRAG_PX от точки нажатия) — снимаем выделение, на время жеста `select-none` у доски (выделение не растёт и не
 *  прокручивает ленту), на отпускании — onAttempt. Внутри карточки выделять текст по-прежнему можно. Палец: держат на
 *  карточке HOLD_MS не сдвигаясь — onAttempt (листание ленты пальцем не трогаем — это прокрутка). */
function useDragAttempt(rootRef: React.RefObject<HTMLDivElement | null>, onAttempt: ((a: DragAttempt) => void) | undefined) {
  const [active, setActive] = useState(false);
  const cb = useRef(onAttempt);
  useEffect(() => { cb.current = onAttempt; }, [onAttempt]);
  const enabled = !!onAttempt;
  const onPointerDown = useCallback((e: React.PointerEvent) => {
    if (!enabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const target = e.target as HTMLElement;
    if (target.closest('button, a, input, textarea, select, label, [role="button"], [contenteditable="true"]')) return;
    const card = target.closest<HTMLElement>('[data-task-id]');
    const col = card?.closest<HTMLElement>('[data-column]');
    if (!card || !col || !rootRef.current?.contains(card)) return;
    const from = col.dataset.column ?? '';
    const x0 = e.clientX, y0 = e.clientY;
    const colAt = (x: number, y: number) => {
      const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-column]');
      return el && rootRef.current?.contains(el) ? el : null;
    };
    const fire = (x: number, y: number) => {
      const to = colAt(x, y);
      cb.current?.({ from, to: to?.dataset.column ?? null, toCustom: to?.dataset.custom === '1' });
    };
    if (e.pointerType === 'mouse') {
      let dragging = false;
      const move = (ev: PointerEvent) => {
        if (dragging) { window.getSelection()?.removeAllRanges(); return; }
        // Курсор ушёл с карточки (и дальше порога от точки нажатия) — это перетаскивание, а не выделение текста в ней.
        const out = !card.contains(document.elementFromPoint(ev.clientX, ev.clientY));
        if (out && Math.hypot(ev.clientX - x0, ev.clientY - y0) > DRAG_PX) {
          dragging = true;
          window.getSelection()?.removeAllRanges();
          setActive(true);
        }
      };
      const up = (ev: PointerEvent) => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        if (!dragging) return;
        window.getSelection()?.removeAllRanges();
        setActive(false);
        if (ev.type === 'pointerup') fire(ev.clientX, ev.clientY);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
      return;
    }
    // Тач/перо: удержание на месте.
    const timer = setTimeout(() => { stop(); fire(x0, y0); }, HOLD_MS);
    const move = (ev: PointerEvent) => { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > 10) stop(); };
    function stop() {
      clearTimeout(timer);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    }
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  }, [enabled, rootRef]);
  return { active, onPointerDown: enabled ? onPointerDown : undefined };
}

export interface CardCtx {
  column: string;
  draggable: boolean;
  dragging: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  selected: boolean | null;
  onSelect?: () => void;
}

export interface KanbanDnd<T> {
  enabled: boolean;
  canDrag: (t: T, colKey: string) => boolean;
  canDrop: (t: T, fromKey: string, toKey: string) => boolean;
  onDrop: (t: T, toKey: string) => void;
}

/** Затухание у краёв ленты — только когда правда есть что скроллить. */
function useEdges(dep: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    setEdges({ left: el.scrollLeft > 4, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4 });
  }, []);
  useEffect(() => {
    measure();
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure, dep]);
  return { ref, edges, measure };
}

export function KanbanBoard<T, K = number>({ columns, custom, itemKey, selectKey, renderCard, renderItems, dnd, select = null, phoneDefault, width = 'fluid', ariaLabel = 'Колонка', groups, jumpTo, onDragAttempt }: {
  columns: KanbanColumn<T>[];
  custom?: { columns: KanbanColumn<T>[]; onAdd?: () => void; addDisabled?: boolean; addHint?: string } | null;
  itemKey: (t: T) => string | number;
  selectKey?: (t: T) => K;
  renderCard: (t: T, ctx: CardCtx) => ReactNode;
  renderItems?: (col: KanbanColumn<T>, items: T[], renderOne: (t: T) => ReactNode) => ReactNode;
  dnd?: KanbanDnd<T> | null;
  select?: SelectApi<T, K> | null;
  phoneDefault?: string | null;
  width?: 'fluid' | 'fixed' | 'wide';
  ariaLabel?: string;
  groups?: KanbanGroup[] | null;
  jumpTo?: { key: string; seq: number } | null;
  onDragAttempt?: (a: DragAttempt) => void;
}) {
  const mine = useMemo(() => (custom?.columns ?? []).map(c => ({ ...c, custom: true })), [custom?.columns]);
  const all = useMemo(() => [...columns, ...mine], [columns, mine]);
  const selKey = (selectKey ?? (itemKey as unknown as (t: T) => K));

  const [drag, setDrag] = useState<{ item: T; from: string } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const endDrag = () => { setDrag(null); setOver(null); };

  // Колонка, показанная на телефоне: выбранная чипом → phoneDefault → первая непустая.
  const [phonePick, setPhonePick] = useState<string | null>(null);
  const shownPhone = (phonePick && all.some(c => c.key === phonePick) ? phonePick : null)
    ?? (phoneDefault && all.some(c => c.key === phoneDefault && c.items.length > 0) ? phoneDefault : null)
    ?? all.find(c => c.items.length > 0)?.key ?? all[0]?.key ?? '';

  const board = useEdges(all);
  const attempt = useDragAttempt(board.ref, dnd?.enabled ? undefined : onDragAttempt);
  const chips = useEdges(all);
  const firstChipScroll = useRef(true);
  useEffect(() => {
    const el = chips.ref.current;
    if (!el) return;
    const active = el.querySelector<HTMLElement>(`[data-tab-key="${CSS.escape(shownPhone)}"]`);
    if (active) {
      // Сдвигаем только ленту (scrollIntoView прокрутил бы и страницу по вертикали).
      const l = active.offsetLeft - el.offsetLeft;
      const r = l + active.offsetWidth;
      const target = l < el.scrollLeft ? l - 8 : r > el.scrollLeft + el.clientWidth ? r - el.clientWidth + 8 : null;
      if (target !== null) el.scrollTo({ left: target, behavior: firstChipScroll.current ? 'auto' : 'smooth' });
    }
    firstChipScroll.current = false;
    chips.measure();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownPhone]);

  // Переход к колонке/группе снаружи (плитки показателей повторки): телефон — выбрать колонку, sm+ — прокрутить ленту.
  useEffect(() => {
    if (!jumpTo) return;
    const inGroup = all.filter(c => c.group === jumpTo.key);
    const target = all.find(c => c.key === jumpTo.key) ?? inGroup.find(c => c.items.length > 0) ?? inGroup[0];
    if (target) setPhonePick(target.key);
    const el = board.ref.current?.querySelector<HTMLElement>(inGroup.length ? `[data-group="${CSS.escape(jumpTo.key)}"]` : `[data-column="${CSS.escape(jumpTo.key)}"]`);
    if (el && el.offsetParent !== null) el.scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpTo?.seq]);

  const dropOk = (col: KanbanColumn<T>) => !!drag && !!dnd && !col.custom && col.key !== drag.from && dnd.canDrop(drag.item, drag.from, col.key);

  const renderColumn = (col: KanbanColumn<T>) => {
    const ok = dropOk(col);
    const dim = !!drag && !ok && col.key !== drag.from;
    const count = col.count ?? col.items.length;
    const slim = col.items.length === 0 && !col.custom && !col.keepWide;
    const fluid = width === 'fluid';
    const renderOne = (t: T) => {
      const k = selKey(t);
      const draggable = !!dnd?.enabled && !col.custom && !select && dnd.canDrag(t, col.key);
      return (
        <div key={itemKey(t)} className="contents">
          {renderCard(t, {
            column: col.key,
            draggable,
            dragging: !!drag && itemKey(drag.item) === itemKey(t),
            onDragStart: () => setDrag({ item: t, from: col.key }),
            onDragEnd: endDrag,
            selected: select ? select.has(k) : null,
            onSelect: select ? () => select.toggle(t) : undefined,
          })}
        </div>
      );
    };
    return (
      <section key={col.key} data-column={col.key} data-custom={col.custom ? '1' : undefined} aria-label={col.title}
        onDragOver={e => { if (ok) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (over !== col.key) setOver(col.key); } }}
        onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(o => (o === col.key ? null : o)); }}
        onDrop={e => { e.preventDefault(); const d = drag; endDrag(); if (d && ok) dnd!.onDrop(d.item, col.key); }}
        className={`${col.key === shownPhone ? 'flex' : 'hidden'} w-full min-w-0 shrink-0 flex-col overflow-hidden rounded-xl bg-[var(--color-bg-surface)] transition-opacity sm:flex sm:h-full ${slim ? 'sm:w-12' : fluid ? 'sm:min-w-[300px] sm:max-w-[460px] sm:flex-1' : width === 'wide' ? 'sm:w-80 sm:max-w-[85vw]' : 'sm:w-72 sm:max-w-[85vw]'} ${dim ? 'opacity-40' : ''} ${over === col.key ? 'ring-2 ring-[var(--color-accent)]' : slim && ok ? 'ring-2 ring-[var(--color-accent)]/40' : ''}`}>
        {slim && (
          <div className="hidden h-full flex-col items-center gap-2 py-3 sm:flex" title={`${col.title}: пусто${col.hint ? ` · ${col.hint}` : ''}`}>
            <span aria-hidden className="h-[3px] w-4 shrink-0 rounded-full" style={{ background: col.color }} />
            <span className="text-xs tabular-nums text-[var(--color-text-muted)]">0</span>
            <span className="text-sm font-semibold text-[var(--color-text-secondary)] [writing-mode:vertical-rl]">{col.title}</span>
          </div>
        )}
        <div className={`${slim ? 'flex sm:hidden' : 'flex'} min-h-0 flex-1 flex-col`}>
          <div className="shrink-0 px-2 pt-2">
            <ColumnHeader title={col.title} hint={col.hint} count={count} sum={col.sum} color={col.color} custom={col.custom}
              menu={col.menu} extra={col.headerExtra} sub={col.headerSub}>
              {select && col.selectable !== false && <SelectAllButton items={col.items} select={select} keyOf={selKey} />}
            </ColumnHeader>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overflow-x-hidden p-2">
            {renderItems ? renderItems(col, col.items, renderOne) : (
              <div className={fluid ? 'grid min-w-0 gap-2 [grid-template-columns:repeat(auto-fill,minmax(min(100%,280px),1fr))]' : 'flex min-w-0 flex-col gap-2'}>
                {col.items.map(renderOne)}
              </div>
            )}
            {col.items.length === 0 && (
              <div className="px-1 py-3 text-center text-xs text-[var(--color-text-muted)]">{col.emptyText ?? (col.custom ? 'Сейчас ничего не подходит.' : 'пусто')}</div>
            )}
            {col.more && <div className="px-1 text-center text-xs text-[var(--color-text-muted)]">{col.more}</div>}
            {col.after}
          </div>
          {col.footer && <div className="shrink-0 px-2 pb-2">{col.footer}</div>}
        </div>
      </section>
    );
  };

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2 px-4 pb-4 pt-3 sm:min-h-0 sm:px-6">
      {/* Телефон: переключатель колонок — одна лента чипов (решение владельца 08.12: «одна колонка + чипы»). */}
      <div className="relative min-w-0 sm:hidden">
        <div ref={chips.ref} onScroll={chips.measure} className="scrollbar-none flex min-w-0 gap-1.5 overflow-x-auto" role="tablist" aria-label={ariaLabel}>
          {all.map(c => {
            const on = c.key === shownPhone;
            return (
              <button key={c.key} type="button" role="tab" aria-selected={on} data-tab-key={c.key} onClick={() => setPhonePick(c.key)}
                className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm ${on ? 'border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent)]' : c.custom ? 'border-dashed border-[var(--color-border)] text-[var(--color-text)]' : 'border-[var(--color-border)] text-[var(--color-text)]'}`}>
                <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: c.custom ? 'var(--color-accent)' : c.color }} />
                {c.title}<span className="tabular-nums opacity-70">{c.count ?? c.items.length}</span>
              </button>
            );
          })}
          {custom?.onAdd && (
            <button type="button" onClick={custom.onAdd} disabled={custom.addDisabled}
              className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-full border border-dashed border-[var(--color-border)] px-3 text-sm text-[var(--color-text-muted)] disabled:opacity-50">
              + Своя колонка
            </button>
          )}
        </div>
        {chips.edges.left && <div aria-hidden className="pointer-events-none absolute inset-y-0 left-0 w-6 bg-gradient-to-r from-[var(--color-bg)] to-transparent" />}
        {chips.edges.right && <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-gradient-to-l from-[var(--color-bg)] to-transparent" />}
      </div>

      <div className="relative min-w-0 flex-1 sm:min-h-0">
        <div ref={board.ref} onScroll={board.measure} onPointerDown={attempt.onPointerDown} className={`scroll-x h-full ${attempt.active ? 'select-none' : ''}`}>
          <div className="flex h-full min-w-0 items-stretch gap-2.5">
            {groups?.length ? (() => {
              // Группы колонок (повторка: Пул · Дозвон · Повторная воронка · Разбор · Скрытые) — подпись над группой на sm+.
              const used = new Set<string>();
              const out = groups.map((g, i) => {
                const cols = columns.filter(c => c.group === g.key);
                cols.forEach(c => used.add(c.key));
                if (!cols.length) return null;
                return (
                  <div key={`g:${g.key}`} data-group={g.key} className={`contents sm:flex sm:h-full sm:shrink-0 sm:flex-col sm:gap-2 ${i ? 'sm:ml-2.5' : ''}`}>
                    <div className="hidden w-max max-w-[calc(100vw-48px)] px-1 sm:block">
                      <div className="text-sm font-semibold text-[var(--color-text)]">{g.title}</div>
                      {g.hint && <div className="text-xs text-[var(--color-text-muted)]">{g.hint}</div>}
                    </div>
                    <div className="contents sm:flex sm:min-h-0 sm:flex-1 sm:items-stretch sm:gap-2.5">{cols.map(renderColumn)}</div>
                  </div>
                );
              });
              return <>{out}{columns.filter(c => !used.has(c.key)).map(renderColumn)}</>;
            })() : columns.map(renderColumn)}
            {(mine.length > 0 || custom?.onAdd) && (
              // Свои колонки — отдельной группой, пунктир слева (как в повторке и «Сегодня» больших).
              <div className="contents sm:ml-1 sm:flex sm:h-full sm:shrink-0 sm:flex-col sm:gap-2 sm:border-l sm:border-dashed sm:border-[var(--color-border)] sm:pl-4">
                <div className="hidden w-max px-1 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)] sm:block">
                  Свои колонки <span className="font-normal normal-case tracking-normal">· по вашим условиям</span>
                </div>
                <div className="contents sm:flex sm:min-h-0 sm:flex-1 sm:items-stretch sm:gap-2.5">
                  {mine.map(renderColumn)}
                  {custom?.onAdd && <span className="hidden sm:contents"><AddColumnTile disabled={!!custom.addDisabled} onClick={custom.onAdd} hint={custom.addHint} /></span>}
                </div>
              </div>
            )}
          </div>
        </div>
        {board.edges.left && <div aria-hidden className="pointer-events-none absolute inset-y-0 left-0 hidden w-8 bg-gradient-to-r from-[var(--color-bg)] to-transparent sm:block" />}
        {board.edges.right && <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 hidden w-8 bg-gradient-to-l from-[var(--color-bg)] to-transparent sm:block" />}
      </div>
    </div>
  );
}

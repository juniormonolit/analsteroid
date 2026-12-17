'use client';
// Канбан больших чеков (решения владельца 18.11, ai_docs/fresh_docs/BIG_DEALS_KANBAN_SPEC.md).
// Карточка = задача Битрикса из 6 проектов больших сделок. Колонки — общая сетка (engine/config
// BIG_COLUMNS), вкладки: «Доска», «Сегодня» (что делать прямо сейчас — колонками, со своими колонками)
// и «Аналитика» (по менеджерам, только canManage). Данные — GET /api/big-deals-kanban?<фильтры>
// (контракт engine/types.ts, query — ui/filters.ts), перенос — POST /api/big-deals-kanban/action.
// Перетаскивание — только мышью (десктоп, canManage); на таче перенос делается из карточки задачи.
// Массовое закрытие — режим выделения или «⋯ → Закрыть массово по правилу…» в шапке колонки (MassCloseModal).
// С 08.12 (ТЗ «единый канбан», этап 4) — на общем каркасе components/kanban: KanbanPage (вкладки, поиск, быстрые
// фильтры, «Фильтры · N», «Выбрать», «Как работать?»; на телефоне всё, кроме поиска, свёрнуто в одну кнопку),
// KanbanBoard (на телефоне — одна колонка + чипы-переключатели), KanbanCard (меню «⋯» на карточке), SelectionBar.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, UserX, X } from 'lucide-react';
import { enumParam, stringParam, useUrlState } from '@/lib/hooks/useUrlState';
import { useDebouncedSearch } from '@/components/kanban/useDebouncedSearch';
import { useOpenTask, useTaskSeen } from '@/components/kanban/useOpenTask';
import { useSelection } from '@/components/kanban/useSelection';
import { useIsMobile, useIsTouch } from '@/lib/hooks/useMediaQuery';
import { SearchSelect } from '@/components/ui/SearchSelect';
import { SearchMultiSelect } from '@/components/ui/SearchMultiSelect';
import { BIG_COLUMNS, type BigColumnKey } from '../engine/config';
import type { BigBoardResponse, BigColumnData, BigCustomColumn, BigFilters, BigTaskCard, BigTodaySection } from '../engine/types';
import { BigTaskCardView } from './BigTaskCardView';
import { TaskDrawer } from './TaskDrawer';
import { MassCloseModal, ConfirmCloseModal } from './MassCloseModal';
import { BigFilterFields, useBigFilters } from './BigFiltersPanel';
import { CustomColumnModal, type CustomSaveFn } from './CustomColumnModal';
import { TodayColumns, type MenuItem, type SelectApi } from './TodayColumns';
import { BigAnalyticsView } from './BigAnalyticsView';
import { filtersToParams, mergeFilters, todayRule } from './filters';
import { cardAmount, fmtDT, moneyShort } from './format';
import { KanbanNotice, KanbanPage, PageTabs, type QuickFilter } from '@/components/kanban/KanbanPage';
import { KanbanBoard, type KanbanColumn } from '@/components/kanban/KanbanBoard';
import { SelectionBar } from '@/components/kanban/SelectionBar';
import { Modal } from '@/components/ui/Modal';
import { mockBoard, mockCustomColumns } from './mockBoard';
import { useKanbanMarks, useRecordOpened } from '@/features/kanban-marks/ui/useKanbanMarks';
import { FavoriteStar, useKanbanMarksPanel, type MarkRow } from '@/features/kanban-marks/ui/KanbanMarks';

const VIEWS = ['board', 'today', 'analytics'] as const;
/** Колонки, перенос в которые закрывает задачу (engine/config AUTO_COMPLETE_COLUMNS) — сначала подтверждение. */
const CLOSING: ReadonlySet<BigColumnKey> = new Set(['lost_check', 'lost_done']);
const FINAL = new Set(BIG_COLUMNS.filter(c => c.final).map(c => c.key));

class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }

const cardSum = (cards: BigTaskCard[]) => cards.reduce((s, c) => s + (c.deal?.amount || c.taskAmount || 0), 0);

/** Карточку — в её колонку (card.column), из остальных убрать; в «Сегодня» — заменить на месте. */
function placeCard(d: BigBoardResponse, card: BigTaskCard): BigBoardResponse {
  const columns = d.columns.map(col => {
    const had = col.cards.some(c => c.id === card.id);
    const rest = col.cards.filter(c => c.id !== card.id);
    if (col.key === card.column) {
      const cards = had ? col.cards.map(c => (c.id === card.id ? card : c)) : [card, ...rest];
      return { ...col, cards, total: col.total + (had ? 0 : 1), sum: cardSum(cards) };
    }
    return had ? { ...col, cards: rest, total: Math.max(0, col.total - 1), sum: cardSum(rest) } : col;
  });
  const today = d.today.map(s => ({ ...s, cards: s.cards.map(c => (c.id === card.id ? card : c)) }));
  return { ...d, columns, today };
}

const selKey = (c: BigTaskCard) => c.id;

function findCard(d: BigBoardResponse | undefined, id: number): BigTaskCard | null {
  if (!d || !id) return null;
  for (const col of d.columns) for (const c of col.cards) if (c.id === id) return c;
  for (const s of d.today) for (const c of s.cards) if (c.id === id) return c;
  return null;
}

type MassMode = { taskIds: number[] } | { filters: BigFilters; title: string };

export function BigDealsKanbanPage() {
  const qc = useQueryClient();
  const [view, setView] = useUrlState('view', { ...enumParam(VIEWS, 'board'), mode: 'push' });
  const f = useBigFilters();
  const { filters, sort } = f;
  const [mockParam] = useUrlState('mock', stringParam(''));
  // Моковая доска — только в dev (проверка экрана без движка/входа). В проде флаг ничего не делает.
  const mock = process.env.NODE_ENV !== 'production' && mockParam === '1';
  const isTouch = useIsTouch();

  // Поиск: печатаем локально, в URL и запрос — с паузой (не дёргать API каждой буквой).
  const { q, setQ } = f;
  const search = useDebouncedSearch(q, setQ, { syncFromUrl: true });
  // Ищет по всему, что видно на карточке и в окне (17.12); на телефоне поле узкое — короткая подсказка.
  const narrow = useIsMobile();

  const qs = useMemo(() => filtersToParams(filters, sort).toString(), [filters, sort]);
  const queryKey = useMemo(() => ['big-deals-kanban', mock ? 'mock' : '', qs], [mock, qs]);
  const { data, error, isLoading, isFetching, refetch } = useQuery<BigBoardResponse, ApiError>({
    queryKey,
    queryFn: async () => {
      if (mock) return mockBoard(filters, sort);
      const r = await fetch(`/api/big-deals-kanban${qs ? `?${qs}` : ''}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new ApiError(r.status, j.error ?? `Ошибка ${r.status}`);
      return j as BigBoardResponse;
    },
    refetchInterval: mock ? false : 60_000,
    staleTime: mock ? Infinity : 30_000,
    placeholderData: prev => prev,
  });
  const refreshBoard = useCallback(() => qc.invalidateQueries({ queryKey: ['big-deals-kanban'] }), [qc]);

  // Тост: ошибка переноса (откат уже сделан) — красный; «ссылка скопирована» — нейтральный.
  const [toast, setToastState] = useState<{ text: string; ok?: boolean } | null>(null);
  const setToast = useCallback((text: string | null, ok = false) => setToastState(text ? { text, ok } : null), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  const moveCard = useCallback(async (card: BigTaskCard, column: BigColumnKey) => {
    if (card.column === column) return;
    await qc.cancelQueries({ queryKey });
    const prev = qc.getQueryData<BigBoardResponse>(queryKey);
    if (!prev) return;
    qc.setQueryData<BigBoardResponse>(queryKey, placeCard(prev, { ...card, column, daysInColumn: 0, stuck: false, inColumnSince: new Date().toISOString() }));
    if (mock) return;
    try {
      const r = await fetch('/api/big-deals-kanban/action', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'move', taskId: card.id, column }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error) throw new Error(j.error ?? `Ошибка ${r.status}`);
      if (j.card) qc.setQueryData<BigBoardResponse>(queryKey, d => (d ? placeCard(d, j.card as BigTaskCard) : d));
    } catch (e) {
      qc.setQueryData(queryKey, prev);
      setToast(`Не удалось перенести задачу № ${card.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [qc, queryKey, mock, setToast]);

  // Перенос в «Не продано» закрывает задачу — сначала подтверждение (владелец 18.11).
  const [pendingMove, setPendingMove] = useState<{ card: BigTaskCard; column: BigColumnKey } | null>(null);
  const requestMove = useCallback((card: BigTaskCard, column: BigColumnKey) => {
    if (CLOSING.has(column)) setPendingMove({ card, column });
    else moveCard(card, column);
  }, [moveCard]);

  // Открытая карточка — в URL (?task=, push), чтобы ссылку можно было переслать. Если после фильтра задачи на доске
  // нет — держим последний открытый снимок, чтобы окно не схлопнулось (components/kanban/useOpenTask).
  const findOpen = useCallback((id: number) => findCard(data, id), [data]);
  const { openTask: openCard, onOpen, close: closeTask, setTaskParam, update: updateOpen } = useOpenTask(findOpen);

  // «Недавние и избранное» (16.12): строки — из карточек, которые эта доска уже загрузила для пользователя (его зона).
  const marks = useKanbanMarks('big', mock);
  useRecordOpened(marks, openCard ? { id: openCard.id, title: openCard.title } : null);
  const markRow = useCallback((id: number): MarkRow | null => {
    const c = findCard(data, id);
    if (!c) return null;
    const col = BIG_COLUMNS.find(x => x.key === c.column);
    const amount = cardAmount(c);
    return {
      title: c.client ?? c.productGroup ?? c.title,
      sub: [c.client ? c.productGroup : null, c.responsible.name].filter(Boolean).join(' · ') || null,
      amount: amount ? moneyShort(amount) : null,
      chip: col ? { label: col.title, color: `#${col.color}` } : null,
    };
  }, [data]);
  const marksPanel = useKanbanMarksPanel({ board: 'big', marks, resolve: markRow, openId: openCard?.id ?? null, onOpen: id => setTaskParam(String(id)) });

  // «Новое» (владелец 25.11): открыли карточку — отметить просмотренной (POST …/seen), точку снять сразу; прошлую
  // отметку держим, пока окно открыто, — по ней в ленте разделитель «новое с прошлого раза».
  const lastSeenAt = useTaskSeen(openCard, {
    url: mock ? null : id => `/api/big-deals-kanban/task/${id}/seen`,
    initial: c => c.fresh?.since ?? null,
    onMark: c => { if (c.fresh) qc.setQueryData<BigBoardResponse>(queryKey, d => (d ? placeCard(d, { ...c, fresh: null }) : d)); },
  });

  const canManage = !!data?.canManage;
  const onlyControl = f.ctl;
  const controlCount = useMemo(() => {
    if (!data) return null;
    const ids = new Set<number>();
    for (const c of data.columns) for (const k of c.cards) if (k.state === 'control' && k.column !== 'lost_check' && k.column !== 'lost_done') ids.add(k.id);
    return ids.size;
  }, [data]);
  // «Нераспределённые» (РОП 19.11): открытые задачи без менеджера — исполнитель РОП/директор (card.unassigned).
  const unassignedCount = useMemo(() => {
    if (!data) return null;
    const ids = new Set<number>();
    for (const c of data.columns) for (const k of c.cards)
      if (k.unassigned && k.state !== 'done' && k.column !== 'sold' && k.column !== 'lost_check' && k.column !== 'lost_done') ids.add(k.id);
    return ids.size;
  }, [data]);
  const freshCount = useMemo(() => {
    if (!data) return null;
    const ids = new Set<number>();
    for (const c of data.columns) for (const k of c.cards) if (k.fresh?.kinds.length) ids.add(k.id);
    return ids.size;
  }, [data]);
  const dragEnabled = canManage && !isTouch;
  const activeView = view === 'analytics' && data && !canManage ? 'board' : view;
  // Поиск дал пустую доску / пустое «Сегодня» — подсказка «Ничего не нашлось» (колонки при этом на месте, просто пустые).
  const searchEmpty = !!q.trim() && !!data && !isFetching && (activeView === 'board'
    ? data.columns.every(c => c.cards.length === 0)
    : activeView === 'today' ? data.today.every(s => s.cards.length === 0) : false);

  // ── Режим выделения и массовое закрытие (только canManage) ──
  const selection = useSelection<BigTaskCard>(selKey, canManage);
  const { mode: selectMode, setMode: setSelectMode, exit: exitSelect, selected, setSelected, select } = selection;
  const [mass, setMass] = useState<MassMode | null>(null);

  const boardMenu = useCallback((col: BigColumnData): MenuItem[] => (canManage && !FINAL.has(col.key) && col.total > 0 ? [
    { label: 'Закрыть массово по правилу…', onClick: () => setMass({ filters: mergeFilters(filters, { columns: [col.key] }), title: `колонка «${col.title}»` }) },
  ] : []), [canManage, filters]);
  const todayMenu = useCallback((sec: BigTodaySection): MenuItem[] => {
    if (!canManage || sec.total === 0) return [];
    // Своя колонка считается от проектов/менеджера/поиска доски + свои условия; стандартная — от всех фильтров доски.
    const rule = sec.custom ? sec.custom.filters : todayRule(sec.key);
    if (!rule) return [];
    const base: BigFilters = sec.custom ? { groups: filters.groups, manager: filters.manager, q: filters.q } : filters;
    return [{ label: 'Закрыть массово по правилу…', onClick: () => setMass({ filters: mergeFilters(base, rule), title: `«${sec.title}»` }) }];
  }, [canManage, filters]);

  // ── Свои колонки «Сегодня» ──
  const [colEdit, setColEdit] = useState<BigCustomColumn | 'new' | null>(null);
  const saveColumn: CustomSaveFn = async d => {
    if (mock) { mockCustomColumns.save(d); await refreshBoard(); return; }
    const r = await fetch('/api/big-deals-kanban/columns', {
      method: d.id ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(j.error ?? `Ошибка ${r.status}`);
    await refreshBoard();
  };
  const deleteColumn = async (id: string) => {
    if (mock) { mockCustomColumns.remove(id); await refreshBoard(); return; }
    const r = await fetch(`/api/big-deals-kanban/columns?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(j.error ?? `Ошибка ${r.status}`);
    await refreshBoard();
  };

  const groupOptions = data?.groups ?? [];
  const selectedGroupIds = useMemo(
    () => (f.groupSel.length ? f.groupSel.map(Number) : groupOptions.map(g => g.id)),
    [f.groupSel, groupOptions],
  );
  const toggleGroup = (id: number) => {
    const s = String(id);
    f.setGroupSel(f.groupSel.includes(s) ? f.groupSel.filter(x => x !== s) : [...f.groupSel, s]);
  };
  const todayCount = useMemo(() => new Set((data?.today ?? []).filter(s => !s.custom).flatMap(s => s.cards.map(c => c.id))).size, [data]);

  // ── Меню «⋯» карточки (ТЗ 08.12, этап 4; как CardMenu повторки): то, что уже есть в окне задачи. Изменяющие — теми же
  // API и правами: «Перенести в колонку…» (POST action move, закрывающая колонка — с подтверждением), «Закрыть задачу…»
  // (массовое закрытие по одной задаче, MassCloseModal). Только у canManage, как ряд действий окна.
  const [moveFor, setMoveFor] = useState<BigTaskCard | null>(null);
  // 17.12 (владелец: «чтобы везде было „Скопировать“»): ссылки на задачу и сделку в Битриксе тоже копируются.
  const copyLink = useCallback(async (url: string, what: string) => {
    try { await navigator.clipboard.writeText(url); setToast(`Ссылка ${what} скопирована`, true); }
    catch { window.prompt(`Скопируйте ссылку ${what}`, url); }
  }, [setToast]);
  const cardMenu = useCallback((c: BigTaskCard): MenuItem[] => [
    { label: 'Открыть', onClick: () => onOpen(c) },
    { label: `Задача № ${c.id} в Битриксе ↗`, onClick: () => window.open(c.url, '_blank', 'noopener') },
    ...(c.deal ? [{ label: `Сделка № ${c.deal.id} в Битриксе ↗`, onClick: () => window.open(c.deal!.url, '_blank', 'noopener') }] : []),
    { label: 'Скопировать ссылку на карточку', onClick: () => { void copyLink(`${window.location.origin}/big-deals-kanban?task=${c.id}`, 'на карточку'); } },
    { label: `Скопировать ссылку на задачу № ${c.id}`, onClick: () => { void copyLink(c.url, `на задачу № ${c.id}`); } },
    ...(c.deal ? [{ label: `Скопировать ссылку на сделку № ${c.deal.id}`, onClick: () => { void copyLink(c.deal!.url, `на сделку № ${c.deal!.id}`); } }] : []),
    ...(canManage ? [{ label: 'Перенести в колонку…', onClick: () => setMoveFor(c) }] : []),
    ...(canManage && c.state !== 'done' ? [{ label: 'Закрыть задачу…', danger: true, onClick: () => setMass({ taskIds: [c.id] }) }] : []),
  ], [onOpen, copyLink, canManage]);

  // ── Тулбар ──
  const managers = data?.managers ?? [];
  const productGroups = data?.productGroups ?? [];
  const onBoardViews = activeView !== 'analytics';
  const quick: QuickFilter[] = onBoardViews ? [
    // Быстрый фильтр РОПа (18.11): только «ждёт контроля», без колонок «Не продано» (там тысячи старых отказов); ?ctl=1.
    { key: 'ctl', label: 'Ждёт контроля', icon: <Eye size={16} aria-hidden />, count: controlCount, active: onlyControl, onToggle: () => f.setCtl(!onlyControl),
      title: onlyControl ? 'Показать все задачи' : 'Оставить только задачи, которые ждут вашего контроля' },
    // «Новое» (владелец 25.11): только карточки, где что-то случилось с вашего прошлого открытия; ?fresh=1.
    { key: 'fresh', label: 'Новое', dot: true, count: freshCount, active: f.fresh, onToggle: () => f.setFresh(!f.fresh),
      title: f.fresh ? 'Показать все задачи' : 'Только карточки, где есть новое с вашего прошлого открытия: сообщение, ответ логиста, контроль, стадия сделки' },
    { key: 'unas', label: 'Нераспределённые', icon: <UserX size={16} aria-hidden />, count: unassignedCount, active: f.unas, onToggle: () => f.setUnas(!f.unas),
      title: f.unas ? 'Показать все задачи' : 'Только задачи, где менеджер не назначен (висят на РОПе)' },
  ] : [];

  // Менеджер, товарные группы и проекты — рядом под тулбаром на компьютере, на телефоне — в свёрнутой панели «Фильтры».
  const pickers = (managers.length > 0 || productGroups.length > 0) ? (
    <>
      {managers.length > 0 && (
        // Выбранный менеджер — сплошной заливкой и с «×» рядом (собрание 26.11: выбрал Стадника — «никакой непонятно»,
        // что фильтр включён; бледная рамка терялась среди остальных полей).
        <span className="flex min-w-0 max-w-full items-stretch">
          <SearchSelect ariaLabel="Менеджер" value={f.manager} onChange={f.setManager} allLabel="Все менеджеры" searchable
            searchPlaceholder="Поиск менеджера"
            className={f.manager ? 'min-w-0 max-w-full rounded-r-none border-[var(--color-accent)] bg-[var(--color-accent)] font-semibold text-[var(--color-text-inverse)] hover:bg-[var(--color-accent)] hover:opacity-90 [&_svg]:text-[var(--color-text-inverse)]' : 'min-w-0 max-w-full'}
            options={managers.map(m => ({ value: m.id, label: m.name }))} />
          {f.manager && (
            <button type="button" onClick={() => f.setManager('')} aria-label="Сбросить фильтр по менеджеру" title="Все менеджеры"
              className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-r-lg border border-l-0 border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-text-inverse)] hover:opacity-90">
              <X size={16} />
            </button>
          )}
        </span>
      )}
      {productGroups.length > 0 && (
        <SearchMultiSelect ariaLabel="Товарные группы" allLabel="Любая товарная группа" unitLabel="групп" searchPlaceholder="Поиск группы"
          value={f.products} onChange={f.setProducts} className="min-w-0 max-w-full"
          options={productGroups.map(p => ({ value: p, label: p }))} />
      )}
    </>
  ) : null;

  // Проектов шесть — переносом строки, без горизонтальной ленты (CLAUDE.md, правило 12, вариант flex-wrap).
  // «ЧЛ» / «ЮЛ» (владелец 17.12): переключатель по воронке сделки; повторное нажатие — снова все.
  const clientChips = (
    <div className="flex shrink-0 items-center gap-1.5" role="group" aria-label="Клиент сделки">
      {([['chl', 'ЧЛ', 'Сделки частных лиц'], ['ul', 'ЮЛ', 'Сделки юрлиц']] as const).map(([k, label, title]) => {
        const on = f.client === k;
        return (
          <button key={k} type="button" aria-pressed={on} title={on ? 'Показать все сделки' : title} onClick={() => f.setClient(on ? '' : k)}
            className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border px-3 text-sm ${on ? 'border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent)]' : 'border-[var(--color-border)] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`}>
            {label}
          </button>
        );
      })}
    </div>
  );

  const projectChips = groupOptions.length > 0 ? (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5" role="group" aria-label="Проекты">
      <button type="button" onClick={() => f.setGroupSel([])} aria-pressed={f.groupSel.length === 0}
        className={`inline-flex min-h-11 items-center rounded-full border px-3 text-sm ${f.groupSel.length === 0 ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'border-[var(--color-border)] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`}>
        Все проекты
      </button>
      {groupOptions.map(g => {
        const on = f.groupSel.includes(String(g.id));
        return (
          <button key={g.id} type="button" onClick={() => toggleGroup(g.id)} aria-pressed={on} title={g.name}
            className={`inline-flex min-h-11 items-center rounded-full border px-3 text-sm ${on ? 'border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent)]' : 'border-[var(--color-border)] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`}>
            {g.short}
          </button>
        );
      })}
    </div>
  ) : null;

  const tabs = (
    <PageTabs active={activeView} items={[
      { key: 'board', label: 'Доска', onSelect: () => setView('board') },
      { key: 'today', label: 'Сегодня', count: data ? todayCount : null, onSelect: () => setView('today'),
        title: 'Что сделать прямо сейчас: принять работу, разобрать новые, сдвинуть застрявшие' },
      ...(canManage ? [{ key: 'analytics', label: 'Аналитика', onSelect: () => { exitSelect(); setView('analytics'); },
        title: 'По менеджерам: задач, продано, не продано, конверсия' }] : []),
    ]} />
  );

  return (
    <KanbanPage
      title="Канбан больших чеков"
      status={data ? <span className="text-xs text-[var(--color-text-muted)]">обновлено {fmtDT(data.generatedAt)}</span> : null}
      updating={!!data?.stale || (isFetching && !!data)}
      mock={mock}
      tabs={tabs}
      toolbar={{
        search: { value: search.input, onChange: search.setInput, onClear: search.clear, placeholder: narrow ? 'Клиент, менеджер, телефон…' : 'Поиск: клиент, менеджер, адрес, телефон…' },
        quick,
        filters: onBoardViews ? {
          // На компьютере — поповер, поля длинные: прокрутка внутри, а не за край экрана.
          content: <div className="min-w-0 sm:max-h-[65dvh] sm:overflow-y-auto sm:overflow-x-hidden"><BigFilterFields s={f} /></div>,
          activeCount: f.panelActive,
          onReset: f.resetPanel,
        } : null,
        select: canManage && onBoardViews ? { active: selectMode, onToggle: () => (selectMode ? exitSelect() : setSelectMode(true)), title: 'Отметить задачи галочками и закрыть их разом' } : null,
        guideHref: '/big-deals-kanban/guide',
        marks: marksPanel.button,
        reset: { visible: f.anyActive, onReset: () => { f.resetAll(); search.setInput(''); } },
        below: <div className="flex min-w-0 flex-wrap items-center gap-1.5">{pickers}{clientChips}{projectChips}</div>,
        extraCount: (f.manager ? 1 : 0) + (f.products.length ? 1 : 0) + (f.groupSel.length ? 1 : 0) + (f.client ? 1 : 0),
      }}
      notices={<>
        {error && (
          <KanbanNotice tone="error">
            {error.status === 403 ? 'Недостаточно прав для канбана больших чеков.' : error.message}
            {error.status !== 403 && <button type="button" onClick={() => refetch()} className="ml-2 underline">Повторить</button>}
          </KanbanNotice>
        )}
        {isLoading && !data && !error && <KanbanNotice>Собираю доску — задачи, сделки и звонки…</KanbanNotice>}
        {/* Поиск ничего не нашёл (владелец 17.12: «все колонки пустые» — это не баг, а пустой результат): сказать прямо. */}
        {searchEmpty && (
          <KanbanNotice>
            Ничего не нашлось по «{q}».
            <button type="button" onClick={search.clear} className="tap-target ml-2 underline">Сбросить поиск</button>
          </KanbanNotice>
        )}
      </>}
      side={marksPanel.side}
      overlays={<>
        {marksPanel.overlay}
        {/* Плавающая панель выделения — общая (components/kanban/SelectionBar). */}
        {select && (
          <SelectionBar count={selected.size} onClear={() => setSelected(new Map())} onExit={exitSelect}
            actions={[{ key: 'close', label: 'Закрыть', tone: 'danger', onClick: () => setMass({ taskIds: [...selected.keys()] }) }]} />
        )}

        {openCard && (
          <TaskDrawer card={openCard} canManage={canManage} managers={managers} mock={mock}
            star={<FavoriteStar marks={marks} taskId={openCard.id} title={openCard.title} />}
            lastSeenAt={lastSeenAt}
            columnsOfGroup={data ? data.columns.filter(c => c.groupIds.includes(openCard.groupId)).map(c => c.key) : null}
            onClose={closeTask}
            onChanged={card => {
              if (card) qc.setQueryData<BigBoardResponse>(queryKey, d => (d ? placeCard(d, card) : d));
              // и в открытое окно: закрытая задача уходит с доски — без этого окно держало прежний снимок (168924, 16.12)
              updateOpen(card);
              if (!mock) refreshBoard();
            }} />
        )}

        {colEdit && data && (
          <CustomColumnModal initial={colEdit === 'new' ? null : colEdit} groups={data.groups} productGroups={data.productGroups}
            onSave={saveColumn} onDelete={deleteColumn} onClose={() => setColEdit(null)} />
        )}

        {mass && (
          <MassCloseModal mode={mass} onClose={() => setMass(null)}
            onDone={() => { setMass(null); exitSelect(); refreshBoard(); }} />
        )}

        {moveFor && data && (
          <MoveCardModal card={moveFor} columns={data.columns} onClose={() => setMoveFor(null)}
            onPick={col => { const c = moveFor; setMoveFor(null); requestMove(c, col); }} />
        )}

        {pendingMove && (
          <ConfirmCloseModal count={1}
            onConfirm={() => { const p = pendingMove; setPendingMove(null); moveCard(p.card, p.column); }}
            onCancel={() => setPendingMove(null)} />
        )}

        {toast && (
          <div role={toast.ok ? 'status' : 'alert'} className={`fixed bottom-4 left-1/2 z-50 w-max max-w-[calc(100vw-32px)] -translate-x-1/2 rounded-lg px-4 py-3 text-sm shadow-lg ${toast.ok ? 'bg-[var(--color-text)] text-[var(--color-bg)]' : 'bg-[var(--color-negative)] text-[var(--color-text-inverse)]'}`}>
            {toast.text}
          </div>
        )}
      </>}
    >
      {data && (activeView === 'analytics' ? (
        <BigAnalyticsView filters={filters} mock={mock} />
      ) : activeView === 'today' ? (
        <TodayColumns sections={data.today} groups={data.groups} onOpen={onOpen} select={select} menuFor={todayMenu} cardMenu={cardMenu}
          custom={{ onAdd: () => setColEdit('new'), onEdit: sec => sec.custom && setColEdit(sec.custom) }} />
      ) : (
        <Board data={data} selectedGroupIds={selectedGroupIds} dragEnabled={dragEnabled && !selectMode} onOpen={onOpen} onMove={requestMove}
          select={select} menuFor={boardMenu} cardMenu={cardMenu} />
      ))}
    </KanbanPage>
  );
}

// ── Доска ────────────────────────────────────────────────────────────────────

/** Колонки доски на общей KanbanBoard (ТЗ 08.12, этап 4): сжатие пустых, «ещё N», перетаскивание мышью в колонки своего проекта. */
function Board({ data, selectedGroupIds, dragEnabled, onOpen, onMove, select, menuFor, cardMenu }: {
  data: BigBoardResponse;
  selectedGroupIds: number[];
  dragEnabled: boolean;
  onOpen: (c: BigTaskCard) => void;
  onMove: (c: BigTaskCard, column: BigColumnKey) => void;
  select: SelectApi | null;
  menuFor: (col: BigColumnData) => MenuItem[];
  cardMenu: (c: BigTaskCard) => MenuItem[];
}) {
  const byKey = useMemo(() => new Map(data.columns.map(c => [c.key as string, c])), [data.columns]);
  const columns: KanbanColumn<BigTaskCard>[] = data.columns.map(col => {
    // Колонка, которой нет ни у одного выбранного проекта, — пустая и узкой полоской (в неё и не перетащить).
    const foreign = !col.groupIds.some(id => selectedGroupIds.includes(id));
    return {
      key: col.key,
      title: col.title,
      hint: foreign && col.cards.length === 0 ? 'нет у выбранных проектов' : col.hint,
      color: `#${col.color}`,
      items: col.cards,
      count: col.total,
      sum: col.sum > 0 ? moneyShort(col.sum) : null,
      menu: menuFor(col),
      more: col.total > col.cards.length ? `ещё ${col.total - col.cards.length} — уточните фильтр` : null,
    };
  });
  return (
    <KanbanBoard<BigTaskCard>
      columns={columns}
      itemKey={c => c.id}
      width="fixed"
      ariaLabel="Колонка доски"
      select={select}
      dnd={{
        enabled: dragEnabled,
        canDrag: () => true,
        canDrop: (c, from, to) => to !== from && !!byKey.get(to)?.groupIds.includes(c.groupId),
        onDrop: (c, to) => onMove(c, to as BigColumnKey),
      }}
      renderCard={(c, ctx) => (
        <BigTaskCardView card={c} onOpen={onOpen} draggable={ctx.draggable} dragging={ctx.dragging}
          onDragStart={ctx.onDragStart} onDragEnd={ctx.onDragEnd}
          selected={ctx.selected} onSelect={ctx.onSelect} menu={cardMenu(c)} />
      )}
    />
  );
}

/** «⋯ → Перенести в колонку…» с карточки (для тача, где не перетащить): колонки проекта задачи, кроме текущей. */
function MoveCardModal({ card, columns, onPick, onClose }: {
  card: BigTaskCard; columns: BigColumnData[]; onPick: (col: BigColumnKey) => void; onClose: () => void;
}) {
  const [col, setCol] = useState('');
  const options = columns.filter(c => c.key !== card.column && c.groupIds.includes(card.groupId))
    .map(c => ({ value: c.key, label: c.title, hint: CLOSING.has(c.key) ? 'закроет задачу' : (c.hint ?? null) }));
  return (
    <Modal open onOpenChange={o => { if (!o) onClose(); }} title="Перенести в колонку" desktopWidth="sm:max-w-md">
      <div className="flex min-w-0 flex-col gap-3 text-sm">
        <p className="text-[var(--color-text-secondary)]">{card.productGroup ?? card.title} · № {card.id}</p>
        <SearchSelect ariaLabel="Колонка" value={col} onChange={setCol} options={options} placeholder="Выберите колонку" searchable
          className="min-h-11 w-full min-w-0" />
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className="min-h-11 rounded-lg px-4 text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">Отмена</button>
          <button type="button" disabled={!col} onClick={() => onPick(col as BigColumnKey)}
            className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 text-[var(--color-text-inverse)] disabled:opacity-50">Перенести</button>
        </div>
      </div>
    </Modal>
  );
}

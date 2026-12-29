'use client';
// Канбан повторных продаж (решения владельца 20.10, ai_docs/fresh_docs/REPEAT_KANBAN_SPEC.md).
// Карточка = заказчик. Колонки двигаются только по данным (отгрузки, стадии сделки,
// звонки) — руками ничего не перетаскивается. Ручные действия: задача (+ сделка в
// Битриксе) от РОПа, «выполнено» от менеджера, разбор отказа РОПом.
//
// С 08.12 (ТЗ «единый канбан», этап 3) страница собрана из общих components/kanban: KanbanPage (вкладки, поиск, быстрый
// фильтр «Мои задачи», «Фильтры · N» — на телефоне одной кнопкой, «Выбрать», «Как работать?»), доска и «Сегодня» —
// KanbanBoard (телефон: одна колонка + чипы), карточка — корпус KanbanCard, массовые действия — SelectionBar.
// Здесь — только состояние страницы и связка; куски — в ./board/: карточка (RepeatCard), доска (RepeatBoardView),
// «Сегодня» (TodayBoard), фильтры (Filters), показатели (KpiStrip), окна (TaskModals, DecisionModals, MassModals),
// панель у карточки клиента (SidePanel), мок для dev (mockBoard, ?mock=1).
// Аналитика — вкладкой (?view=analytics), как у больших; отдельный адрес /repeat-kanban/analytics по-прежнему работает.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronsDown, ChevronsUp, RefreshCw, UserCheck, X } from 'lucide-react';
import { listParam, stringParam, useUrlState } from '@/lib/hooks/useUrlState';
import { useDebouncedSearch } from '@/components/kanban/useDebouncedSearch';
import { useMediaQuery } from '@/lib/hooks/useMediaQuery';
import { useSelection } from '@/components/kanban/useSelection';
import { BTN_ACTIVE, BTN_IDLE, KanbanNotice, KanbanPage, PageTabs, type PageTab } from '@/components/kanban/KanbanPage';
import { SelectionBar, type SelectionAction } from '@/components/kanban/SelectionBar';
import type { BigTaskNote } from '@/features/big-deals-kanban/engine/types';
import { DepartmentPicker } from '@/features/reports/ui/FilterBar';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { SearchMultiSelect } from '@/components/ui/SearchMultiSelect';
import { CustomerCardLoader } from '@/features/customers/ui/CustomerCardLoader';
import type { ClientCardTab } from '@/features/client-module/ui/ClientModuleWidget';
import { DEFAULT_HORIZON, HORIZONS, LOST_STAGES, WON_STAGES, fmtHideUntil, horizonOf, type ColumnGroup, type ColumnKey } from '../engine/config';
import { SearchSelect } from '@/components/ui/SearchSelect';
import type { KanbanCard, RepeatBoard } from '../engine/board';
import type { TaskNote } from '../engine/taskNotes';
import { RepeatKanbanSettingsButton } from './RepeatKanbanSettings';
import { RepeatKanbanAnalyticsPage } from './RepeatKanbanAnalyticsPage';
import { QueueView } from './QueueView';
import { TagsModal } from './TagsModal';
import { useKanbanMarks, useRecordOpened } from '@/features/kanban-marks/ui/useKanbanMarks';
import { FavoriteStar, useKanbanMarksPanel, type MarkRow } from '@/features/kanban-marks/ui/KanbanMarks';
import { TASK_STATE } from './taskState';
import { RepeatTaskDrawer } from './RepeatTaskDrawer';
import { TaskCheckModal, useTaskChecks } from './TaskCheck';
import { CustomColumnModal, type ColumnDraft } from './CustomColumns';
import { AutoBrakModal } from './AutoBrak';
import { ApiError, PAGE, canSelectCol, cardName, fmtDT, post, rub } from './board/format';
import { BoardExtrasProvider, type BoardExtras } from './board/context';
import { CardFor, cardMenuItems, type CardAction, type CardHandlers } from './board/RepeatCard';
import type { DragAttempt } from '@/components/kanban/KanbanBoard';
import { dragAttemptText, RepeatBoardView } from './board/RepeatBoardView';
import { TodayBoard } from './board/TodayBoard';
import { RepeatFilterFields, useRepeatFilters } from './board/Filters';
import { KpiStrip } from './board/KpiStrip';
import { KanbanPrimary, KanbanSideActions } from './board/SidePanel';
import { ReassignPicker, RescheduleModal, TaskModal, type ReassignOpts } from './board/TaskModals';
import { BrakNowModal, HideModal, MergeModal, ReviewModal } from './board/DecisionModals';
import { BulkBrakModal, BulkReviewModal, BulkTaskModal } from './board/MassModals';
import { mockOrphans, mockRepeatBoard, MOCK_MANAGERS } from './board/mockBoard';
import { isGone, ORPHAN_REASON_LABEL, type OrphanReason } from '../engine/orphansShared';
import { OrphansView } from './OrphansView';

const CARD_TABS = ['overview', 'deals', 'purchases', 'objects', 'calls', 'questionnaire', 'ai'] as const;
const VIEWS = ['board', 'today', 'queue', 'orphans', 'analytics'] as const;
type View = (typeof VIEWS)[number];
const keyOfCard = (c: KanbanCard) => c.clientKey;
/** Иконка-кнопка шапки (обновить, свернуть показатели). */
const ICON_BTN = `${BTN_IDLE} min-w-11 px-0`;

export function RepeatKanbanPage() {
  const qc = useQueryClient();
  // ?mock=1 — только в dev: доска без API (мок — board/mockBoard.ts).
  const [mockParam] = useUrlState('mock', stringParam(''));
  const mock = process.env.NODE_ENV !== 'production' && mockParam === '1';
  const [mgrs, setMgrs] = useUrlState('managers', listParam([]));
  // «Ничьи задачи» (отзыв РОПа 14.12): доска по всем неработающим аккаунтам зоны — ?orphans=1 + их id в managers.
  const [orph, setOrph] = useUrlState('orphans', stringParam(''));
  const [depts, setDepts] = useUrlState('dept', listParam([]));
  // Период доски (собрание 10.12): по умолчанию — заказчики с отгрузкой за последний год, выбор помним на аккаунте.
  const [hz, setHz] = useUrlState('hz', stringParam(''));
  const horizon = horizonOf(hz);
  const f = useRepeatFilters();
  // Отдел сохраняется на аккаунте (владелец 29.10, users.ui_prefs): нет ?dept= в ссылке — подставляем сохранённый,
  // доску грузим после этого (иначе сначала прилетит вся зона, потом отдел).
  const [prefsReady, setPrefsReady] = useState(false);
  // Свои колонки «Сегодня» (10.11): чужие общие, скрытые у себя; окно колонки (null — закрыто, 'new' — новая).
  const [hiddenCols, setHiddenCols] = useState<number[]>([]);
  const [colEdit, setColEdit] = useState<ColumnDraft | 'new' | null>(null);
  const loadHidden = useCallback(() => fetch('/api/me/ui-prefs').then(r => (r.ok ? r.json() : null)).then(j => { if (Array.isArray(j?.prefs?.hiddenTodayColumns)) setHiddenCols(j.prefs.hiddenTodayColumns as number[]); return j; }).catch(() => null), []);
  useEffect(() => {
    if (mock) { setPrefsReady(true); return; }
    const sp = new URLSearchParams(window.location.search);
    if (sp.has('dept') && sp.has('hz')) {
      setPrefsReady(true);
      void loadHidden();
      return;
    }
    loadHidden().then(j => {
      const saved = j?.prefs?.repeatKanbanDepts;
      if (!sp.has('dept') && Array.isArray(saved) && saved.length) setDepts(saved as string[]);
      const savedHz = j?.prefs?.repeatKanbanHorizon;
      if (!sp.has('hz') && typeof savedHz === 'string' && HORIZONS.some(h => h.key === savedHz)) setHz(savedHz === DEFAULT_HORIZON ? '' : savedHz);
    }).finally(() => setPrefsReady(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const changeDepts = (ids: string[]) => {
    setDepts(ids);
    if (!mock) void fetch('/api/me/ui-prefs', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repeatKanbanDepts: ids.length ? ids : null }) }).catch(() => {});
  };
  const changeHorizon = (k: string) => {
    setHz(k === DEFAULT_HORIZON ? '' : k);
    if (!mock) void fetch('/api/me/ui-prefs', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repeatKanbanHorizon: k === DEFAULT_HORIZON ? null : k }) }).catch(() => {});
  };
  // Автобрак колонки (12.11 п. 4+7): окно фильтра колонки.
  const [abCol, setAbCol] = useState<{ key: string; title: string } | null>(null);
  const [view, setView] = useUrlState('view', stringParam('board'));
  const [limits, setLimits] = useState<Partial<Record<ColumnKey, number>>>({});
  const touch = useCallback(() => setLimits({}), []);
  // Поиск заказчика (владелец 21.10): ввод — сразу, запрос — через 400 мс после паузы.
  const [q, setQ] = useUrlState('q', stringParam(''));
  const search = useDebouncedSearch(q, setQ, { onCommit: touch });
  // Открытая карточка клиента и её вкладка — в адресе (владелец 23.10: «скопировать ссылку на карточку заказчика в
  // канбане и её состояние — конкретную открытую вкладку»): ?card=<ключ заказчика>&ctab=<вкладка>.
  const [cardKey, setCardKey] = useUrlState('card', stringParam(''));
  const [ctab, setCtab] = useUrlState('ctab', stringParam(''));
  const setOpenCard = (c: KanbanCard | null, tab = '') => { setCardKey(c?.clientKey ?? ''); setCtab(c ? tab : ''); };
  const [taskFor, setTaskFor] = useState<KanbanCard | null>(null);
  const [reviewFor, setReviewFor] = useState<KanbanCard | null>(null);
  const [hideFor, setHideFor] = useState<KanbanCard | null>(null);
  const [hideReqFor, setHideReqFor] = useState<KanbanCard | null>(null);
  const [brakFor, setBrakFor] = useState<KanbanCard | null>(null);
  const [mergeFor, setMergeFor] = useState<KanbanCard | null>(null);
  const [tagsFor, setTagsFor] = useState<KanbanCard | null>(null);
  const [rescheduleFor, setRescheduleFor] = useState<KanbanCard | null>(null);
  const [checkFor, setCheckFor] = useState<KanbanCard | null>(null);
  // Окно задачи (ТЗ 03.12, п. 1): открытая задача — в адресе (?task=<id>, как у больших), шаг истории (push): браузерное
  // «Назад» возвращает к прошлой задаче (собрание 07.12, п. 8).
  const [taskParam, setTaskParam] = useUrlState('task', { ...stringParam(''), mode: 'push' });
  const [gone, setGone] = useState<Set<number>>(new Set());
  // Подтверждения и сообщения — Modal и строка-уведомление вместо confirm()/alert() (ТЗ 03.12, п. 10).
  const [ask, setAsk] = useState<{ title: string; text: string; run: () => Promise<void> } | null>(null);
  const [askBusy, setAskBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(null), 6000); return () => clearTimeout(t); }, [notice]);
  const onDragAttempt = useCallback((a: DragAttempt) => setNotice(dragAttemptText(a)), []);
  // «Скрыть показатели» (владелец 22.10: на ноутбуке плитки занимают слишком много места) — помним в браузере.
  const [kpiHidden, setKpiHiddenState] = useState(false);
  useEffect(() => { try { setKpiHiddenState(localStorage.getItem('repeatKanban.kpiHidden') === '1'); } catch { /* приватный режим */ } }, []);
  const setKpiHidden = (v: boolean) => { setKpiHiddenState(v); try { localStorage.setItem('repeatKanban.kpiHidden', v ? '1' : '0'); } catch { /* приватный режим */ } };
  // Телефон (< sm): плитки показателей свёрнуты в строку «Потенциал» самим KpiStrip, «скрыть показатели» там не действует.
  const isPhone = useMediaQuery('(max-width: 639px)');
  const [bulk, setBulk] = useState<'tasks' | 'brak' | 'review' | null>(null);
  // Переход доски к группе по плитке показателей.
  const [jump, setJump] = useState<{ key: string; seq: number } | null>(null);

  const { data, isLoading, error, refetch, isFetching } = useQuery<RepeatBoard, ApiError>({
    queryKey: ['repeat-kanban', mock ? 'mock' : '', mgrs, depts, horizon.key, ...f.key, q, limits, orph],
    // «Ничьи» без выбранных аккаунтов — не грузим всю зону: ждём, пока пикер заполнит фильтр.
    enabled: prefsReady && !(orph === '1' && !mgrs.length),
    queryFn: async () => {
      if (mock) return mockRepeatBoard({ q, mine: f.mine === '1', tasks: f.taskF, limits });
      const qs = new URLSearchParams();
      if (mgrs.length) qs.set('managers', mgrs.join(','));
      if (orph === '1') qs.set('orphans', '1');
      if (depts.length) qs.set('dept', depts.join(','));
      qs.set('hz', horizon.key);
      f.params(qs);
      if (q) qs.set('q', q);
      for (const [k, v] of Object.entries(limits)) qs.set(`n_${k}`, String(v));
      const r = await fetch(`/api/repeat-kanban?${qs}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new ApiError(r.status, j.error ?? `Ошибка ${r.status}`);
      return j as RepeatBoard;
    },
    // Общий список заказчиков компании ещё считается (первый запуск) — спрашиваем чаще.
    // Тестировщик 22.10: «закрываю сделки в Битриксе — карточка остаётся, пока не обновлю». Копия
    // Битрикса отстаёт на секунды — доска обновляется сразу при возврате на вкладку и раз в минуту.
    refetchInterval: x => (mock ? false : x.state.data?.warming ? 5_000 : 60_000),
    staleTime: 0,
    refetchOnWindowFocus: mock ? false : 'always',
    // Сразу после перезапуска сервера (выкатка) Redis ещё подключается, а пул SA занят — первый запрос может упасть
    // по таймауту соединения. Повторяем 5xx до трёх раз с паузой (живой случай 20.10).
    retry: (n, e) => e.status >= 500 && n < 3,
    retryDelay: n => 3000 * (n + 1),
    placeholderData: prev => prev,
  });

  const refresh = () => qc.invalidateQueries({ queryKey: ['repeat-kanban'] });
  useEffect(() => { setGone(new Set()); }, [data?.generatedAt]);
  // Менеджеры для пикера — отдельным лёгким запросом: кнопка видна сразу, а не после сборки доски.
  const { data: meta } = useQuery<{ managers: { id: string; name: string; load?: number; off?: OrphanReason }[] }>({
    queryKey: ['repeat-kanban-managers', mock ? 'mock' : '', depts],
    queryFn: async () => {
      if (mock) return { managers: MOCK_MANAGERS };
      const qs = new URLSearchParams({ meta: '1' });
      if (depts.length) qs.set('dept', depts.join(','));
      const r = await fetch(`/api/repeat-kanban?${qs}`);
      return r.ok ? r.json() : { managers: [] };
    },
    staleTime: 5 * 60_000,
  });
  const managerOptions: { id: string; name: string; load?: number; off?: OrphanReason }[] = meta?.managers ?? data?.managers ?? [];
  const goneIds = (meta?.managers ?? []).filter(m => isGone(m.off)).map(m => m.id);
  // Открыли «Ничьи» по ссылке/кнопке до загрузки пикера — заполняем фильтр, как только он пришёл.
  useEffect(() => {
    if (orph === '1' && meta && !mgrs.length && goneIds.length) setMgrs(goneIds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orph, meta]);
  const taskLimit = data?.taskLimit ?? 10;
  const loadOf = (id: string) => data?.managerLoad?.[id] ?? meta?.managers.find(m => m.id === id)?.load ?? 0;
  // «И сменить менеджера на …» (владелец 21.10): только РОП и только если включено в настройках.
  const reassignOpts: ReassignOpts | null = data?.canManage && data.reassignEnabled
    ? { managers: managerOptions.map(m => ({ id: m.id, name: m.name })), loadOf } : null;

  // Все карточки доски и «Сегодня» — для комментариев задач, проверок звонков, открытой карточки/задачи.
  const allCards = useMemo(() => [...(data?.columns ?? []).flatMap(c => c.cards), ...(data?.today ?? []).flatMap(t => t.cards)], [data]);
  const visibleTaskIds = useMemo(() => [...new Set(allCards.map(c => c.task?.id).filter((x): x is number => !!x))].sort((a, b) => a - b), [allCards]);
  const { data: notes } = useQuery<Record<string, TaskNote>>({
    queryKey: ['repeat-kanban-notes', visibleTaskIds.join(',')],
    enabled: visibleTaskIds.length > 0 && !mock,
    queryFn: async () => {
      const out: Record<string, TaskNote> = {};
      // Порциями по 200 — длина адреса.
      for (let i = 0; i < visibleTaskIds.length; i += 200) {
        const r = await fetch(`/api/repeat-kanban/task-notes?ids=${visibleTaskIds.slice(i, i + 200).join(',')}`);
        if (r.ok) Object.assign(out, (await r.json()).notes ?? {});
      }
      return out;
    },
    staleTime: 60_000,
    placeholderData: prev => prev,
  });
  const { data: cardNotes } = useQuery<Record<string, BigTaskNote>>({
    queryKey: ['repeat-kanban-card-notes', visibleTaskIds.join(',')],
    enabled: visibleTaskIds.length > 0 && !mock,
    queryFn: async () => {
      const out: Record<string, BigTaskNote> = {};
      for (let i = 0; i < visibleTaskIds.length; i += 200) {
        const r = await fetch(`/api/repeat-kanban/task-notes?cardNotes=1&ids=${visibleTaskIds.slice(i, i + 200).join(',')}`);
        if (r.ok) Object.assign(out, (await r.json()).cardNotes ?? {});
      }
      return out;
    },
    staleTime: 60_000,
    placeholderData: prev => prev,
  });
  // Проверки звонков по сданным/принятым задачам — только тем, кто видит разборы (data.aiCounts есть только у них).
  const checkTaskIds = useMemo(() => [...new Set(allCards.filter(c => c.task && (c.task.state === 'control' || c.task.state === 'done')).map(c => c.task!.id))].sort((a, b) => a - b), [allCards]);
  const { data: taskChecks } = useTaskChecks(checkTaskIds, !!data?.aiCounts && !mock);
  const extras: BoardExtras = useMemo(() => ({
    notes: notes ?? {}, notesReady: notes !== undefined || mock, cardNotes: cardNotes ?? {}, gone,
    tagDefs: new Map((data?.tagDefs ?? []).map(t => [t.id, t])), checks: taskChecks ?? {},
  }), [notes, cardNotes, gone, data?.tagDefs, taskChecks, mock]);

  // Свои колонки в счётчик вкладки не входят (Fable: иначе «Сегодня» раздувается гипотезами РОПа).
  const todayTotal = (data?.today ?? []).filter(t => !t.custom).reduce((s, t) => s + t.total, 0);
  const canManage = !!data?.canManage;
  const viewerId = data?.viewerBitrixId ?? null;
  const openCard = cardKey ? allCards.find(x => x.clientKey === cardKey || x.members.some(m => m.key === cardKey)) ?? null : null;
  const liveTaskCard = taskParam ? allCards.find(x => x.task?.id === Number(taskParam)) ?? null : null;
  // Окно не «улетает» после решения (собрание 07.12, п. 8): карточка ушла с доски — держим её последний снимок,
  // окно открыто для чтения, пока пользователь сам не закроет.
  const [stickyTask, setStickyTask] = useState<KanbanCard | null>(null);
  useEffect(() => { if (liveTaskCard) setStickyTask(liveTaskCard); }, [liveTaskCard]);
  const taskCard = liveTaskCard ?? (stickyTask?.task && String(stickyTask.task.id) === taskParam ? stickyTask : null);

  // «Недавние и избранное» (16.12, общий компонент с большими — features/kanban-marks): строки — из карточек, которые
  // доска уже загрузила для пользователя (его зона и фильтры); нет на доске — серая строка с сохранённым заголовком.
  const marks = useKanbanMarks('repeat', mock);
  useRecordOpened(marks, taskCard?.task ? { id: taskCard.task.id, title: cardName(taskCard) } : null);
  const markRow = useCallback((id: number): MarkRow | null => {
    const c = allCards.find(x => x.task?.id === id);
    if (!c?.task) return null;
    const st = TASK_STATE[c.task.state];
    const amount = c.deal?.amount && c.deal.amount > 0 ? c.deal.amount : null;
    return {
      title: cardName(c), sub: c.managerName || null,
      amount: amount ? (amount >= 1000 ? `${Math.round(amount / 1000)} тыс. ₽` : `${amount} ₽`) : null,
      chip: st ? { label: st.label, color: st.fg } : null,
    };
  }, [allCards]);
  const marksPanel = useKanbanMarksPanel({ board: 'repeat', marks, resolve: markRow, openId: taskCard?.task?.id ?? null, onOpen: id => setTaskParam(String(id)) });

  // Какой вид показать: «Сегодня» и «Очередь» — РОПу, «Аналитика» — по праву canSeeRepeatKanbanAnalytics (data.canSeeAnalytics).
  const wanted: View = (VIEWS as readonly string[]).includes(view) ? view as View : 'board';
  const activeView: View = !data ? (wanted === 'analytics' ? 'analytics' : 'board')
    : (wanted === 'today' || wanted === 'queue' || wanted === 'orphans') && !canManage ? 'board'
      : wanted === 'analytics' && !data.canSeeAnalytics ? 'board' : wanted;

  // «Выбрать» (аудит 21.10: «в работе без задачи» — разом): ключ — заказчик; выбрать можно карточки под задачу и «На разборе».
  const sel = useSelection<KanbanCard, string>(keyOfCard, canManage && activeView === 'board');
  const select = useMemo(() => (sel.select ? { ...sel.select, addAll: (cs: KanbanCard[]) => sel.select!.addAll(cs.filter(c => canSelectCol(c.column))) } : null), [sel.select]);
  const selected = [...sel.selected.values()];
  // Отмеченные «На разборе» — под массовый разбор; остальные — под задачи/брак.
  const selReview = selected.filter(c => c.column === 'review');
  const selWork = selected.filter(c => c.column !== 'review');
  const bulkDone = () => { sel.exit(); refresh(); };

  const handlers: CardHandlers = {
    canManage, viewerId,
    onAutoBrak: canManage ? (key, title) => setAbCol({ key, title }) : null,
    brakHidden: Object.fromEntries(Object.entries(data?.brak ?? {}).map(([k, v]) => [k, v.hidden])),
    select,
    // Карточка с задачей открывает окно задачи, как у больших (владелец 04.12); без задачи — карточку клиента.
    onOpen: c => (c.task ? setTaskParam(String(c.task.id)) : setOpenCard(c)), onTask: setTaskFor, onReview: setReviewFor,
    onAct: (a: CardAction, c) => {
      if (a === 'hide') setHideFor(c);
      else if (a === 'request_hide') setHideReqFor(c);
      else if (a === 'brak_now') setBrakFor(c);
      else if (a === 'merge') setMergeFor(c);
      else if (a === 'tags') setTagsFor(c);
      else if (a === 'reschedule') setRescheduleFor(c);
      else if (a === 'new_task') setTaskFor(c);
      else if ((a === 'accept_task' || a === 'open_task') && c.task) setTaskParam(String(c.task.id));
      else if (a === 'open_ai') setOpenCard(c, 'ai');
      else if (a === 'task_check') setCheckFor(c);
      else if (a === 'accept_hide' || a === 'decline_hide') {
        // Сделка открыта или в отказе — «Отложить до…» (26.10): открытая закроется, после даты — в пул, не на разбор.
        const hideDeal = c.deal && !WON_STAGES.has(c.deal.stageId) ? c.deal.dealId : undefined;
        setAsk({
          title: a === 'accept_hide' ? 'Скрыть заказчика?' : 'Отклонить предложение?',
          text: a === 'accept_hide'
            ? `Скрыть «${cardName(c)}» ${fmtHideUntil(c.hideRequest?.until ?? '')}, как предлагает менеджер?${c.deal && !LOST_STAGES.has(c.deal.stageId) && !WON_STAGES.has(c.deal.stageId) ? ` Сделка #${c.deal!.dealId} закроется в «Больше ничего не нужно».` : ''}`
            : `Отклонить предложение скрыть «${cardName(c)}»? Заказчик останется в пуле.`,
          run: async () => { await post({ action: 'decide_hide', accept: a === 'accept_hide', clientKey: c.clientKey, managerId: c.managerId, column: c.column, dealId: hideDeal }); refresh(); },
        });
      }
      else setAsk({ title: 'Вернуть в пул?', text: `Вернуть «${cardName(c)}» в пул раньше срока?`, run: async () => { await post({ action: 'unhide', clientKey: c.clientKey, managerId: c.managerId, column: c.column }); refresh(); } });
    },
    canMerge: canManage && !!data?.mergeEnabled,
    onUnmerge: (c, m) => setAsk({ title: 'Разъединить карточки?', text: `«${m.name ?? m.key}» снова станет отдельной карточкой.`, run: async () => {
      await post({ action: 'unmerge', clientKey: c.clientKey, managerId: c.managerId, memberKey: m.key, column: c.column });
      setNotice('Готово. Карточки разделятся при обновлении списка заказчиков — меньше минуты.');
      refresh();
    } }),
    onUnbrak: c => setAsk({ title: 'Снять брак?', text: `Снять брак с «${cardName(c)}»? Заказчик вернётся в пул.`, run: async () => { await post({ action: 'unbrak', clientKey: c.clientKey, managerId: c.managerId, column: c.column }); refresh(); } }),
  };
  const sideHandlers: CardHandlers = { ...handlers, select: null };

  if (error?.status === 403) return <AccessDenied reason="Канбан повторных продаж открыт ролям продаж." />;

  const goView = (v: View) => { sel.exit(); setView(v); };
  const openOrphans = () => { setOrph('1'); setMgrs(goneIds); touch(); goView('board'); };
  const leaveOrphans = () => { setOrph(''); setMgrs([]); touch(); };
  const orphanMode = orph === '1' && canManage && activeView === 'board';
  const tabActive = activeView === 'orphans' || orphanMode ? 'orphans' : activeView;
  const tabs: PageTab[] = [
    { key: 'board', label: 'Доска', onSelect: () => { if (orph) { setOrph(''); setMgrs([]); touch(); } goView('board'); } },
    ...(canManage ? [
      { key: 'today', label: 'Сегодня', count: data ? todayTotal : null, title: 'Что решить сегодня: приёмка задач, просрочки, разбор, окно закрывается', onSelect: () => goView('today') },
      { key: 'queue', label: 'Очередь', title: 'Очередь задач: выдаются менеджерам по срочности, когда освобождается место', onSelect: () => goView('queue') },
      { key: 'orphans', label: 'Ничьи задачи', title: 'Доска по всем, кто не работает (отключён в Битриксе, уволен Увольнятором), — оттуда раздать их задачи действующим', onSelect: openOrphans },
    ] : []),
    ...(data?.canSeeAnalytics ? [{ key: 'analytics', label: 'Аналитика', title: 'Кто что делал, проработанность по отделам, результат задач', onSelect: () => goView('analytics') }] : []),
  ];
  const onBoard = activeView === 'board' || activeView === 'today';
  const scopeQs = new URLSearchParams({ ...(mgrs.length ? { managers: mgrs.join(',') } : {}), ...(depts.length ? { dept: depts.join(',') } : {}) }).toString();
  const askFn = (title: string, text: string, run: () => Promise<void>) => setAsk({ title, text, run });
  // Подпись к показателям (собрание 10.12: «цифры шапки честно по фильтру — подпиши, что это за год»): по ответу сервера.
  const hzData = data?.horizon;
  const hzOf = hzData?.months ? HORIZONS.find(h => h.months === hzData.months) : null;
  const scopeNote = hzData && hzOf
    ? `Цифры — по заказчикам с отгрузкой ${hzOf.short} (и с живой повторной сделкой): ${rub.format(hzData.shown)} из ${rub.format(hzData.total)}`
    : null;

  // Отделы и менеджеры работают вместе: отделы сужают список менеджеров, внутри можно отметить нескольких; не отмечен
  // никто — все менеджеры отделов/зоны.
  const scope = (
    <>
      {/* Период доски (собрание 10.12): кого грузить — заказчиков с отгрузкой за год (по умолчанию), 2, 3 года или всех. */}
      <SearchSelect ariaLabel="Период доски: отгрузка за" value={horizon.key} onChange={v => { changeHorizon(v); touch(); }}
        options={HORIZONS.map(h => ({ value: h.key, label: h.months ? `Отгрузка ${h.short}` : 'Все заказчики',
          hint: h.months ? '+ все с живой повторной сделкой' : 'вся база — грузится дольше' }))}
        className={`${horizon.key !== DEFAULT_HORIZON ? BTN_ACTIVE : BTN_IDLE} min-w-0 justify-start`} />
      <DepartmentPicker departmentIds={depts} onDepartmentIdsChange={ids => { changeDepts(ids); setMgrs([]); touch(); }} triggerClassName={depts.length ? BTN_ACTIVE : BTN_IDLE} />
      {managerOptions.length > 0 && (
        <SearchMultiSelect ariaLabel="Менеджеры" allLabel={depts.length ? 'Все менеджеры отделов' : 'Все менеджеры зоны'}
          unitLabel="менеджеров" searchPlaceholder="Поиск менеджера"
          options={managerOptions.map(m => {
            const n = loadOf(m.id);
            if (m.off) return { value: m.id, label: m.name, hint: `${isGone(m.off) ? 'не работает' : 'ещё работает'}: ${ORPHAN_REASON_LABEL[m.off]} · задач в работе: ${n}` };
            return { value: m.id, label: m.name, hint: `${n} из ${taskLimit} активных задач${n >= taskLimit ? ' — перегружен' : ''}` };
          })}
          value={mgrs} onChange={v => { setMgrs(v); touch(); }}
          className={`${mgrs.length ? BTN_ACTIVE : BTN_IDLE} min-w-0 max-w-xs flex-1 justify-start sm:w-48 sm:flex-none`} />
      )}
      {/* Выбранный менеджер — заливка и «×» (ТЗ 03.12, п. 10, как в больших). */}
      {mgrs.length > 0 && (
        <button type="button" onClick={() => { setMgrs([]); setOrph(''); touch(); }} aria-label="Сбросить выбор менеджеров" title="Все менеджеры"
          className="tap-target -ml-1 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]"><X size={16} /></button>
      )}
    </>
  );

  const anyFilter = f.activeCount > 0 || !!q || f.mine === '1';
  const selActions: SelectionAction[] = [
    // Разбор скопом (собрание 12.11): одно решение на все отмеченные «На разборе».
    ...(selReview.length ? [{ key: 'review', label: `Разобрать · ${rub.format(selReview.length)}`, tone: 'primary' as const, onClick: () => setBulk('review') }] : []),
    // Массовый брак (владелец 28.10): тот же путь, что «Сразу в брак», по каждой отмеченной.
    ...(selWork.length ? [{ key: 'brak', label: `В брак · ${rub.format(selWork.length)}`, tone: 'danger' as const, onClick: () => setBulk('brak') }] : []),
    { key: 'tasks', label: `Поставить задачи${selWork.length ? ` · ${rub.format(selWork.length)}` : ''}`, tone: 'primary', disabled: !selWork.length, onClick: () => setBulk('tasks'),
      title: 'Одна задача (и сделка, если нет) на каждого отмеченного заказчика' },
  ];

  return (
    <BoardExtrasProvider value={extras}>
    <KanbanPage
      title="Канбан повторных продаж"
      mock={mock}
      status={data && (
        <span className="text-xs text-[var(--color-text-muted)]"
          title="Карточки двигаются сами — по отгрузкам, стадиям сделки и звонкам. Стадии, звонки и задачи — живые, список заказчиков обновляется раз в 10 минут.">
          обновлено {fmtDT(data.generatedAt)}{data.dataAt ? ` · заказчики на ${fmtDT(data.dataAt)}` : ''}
        </span>
      )}
      updating={isFetching && !!data && !isLoading}
      headerRight={<>
        {data?.canManageSettings && <RepeatKanbanSettingsButton className={BTN_IDLE} />}
        {/* На телефоне не нужна: там плитки и так свёрнуты в строку «Потенциал» (KpiStrip). */}
        {data?.kpi && onBoard && (
          <span className="hidden sm:inline-flex">
            <button type="button" onClick={() => setKpiHidden(!kpiHidden)} aria-pressed={kpiHidden}
              aria-label={kpiHidden ? 'Показать показатели' : 'Скрыть показатели'} title={kpiHidden ? 'Показать показатели' : 'Скрыть показатели — больше места под доску'}
              className={ICON_BTN}>
              {kpiHidden ? <ChevronsDown size={16} /> : <ChevronsUp size={16} />}
            </button>
          </span>
        )}
        <button type="button" onClick={() => refetch()} aria-label="Обновить" title="Обновить" className={ICON_BTN}>
          <RefreshCw size={16} className={isFetching ? 'animate-spin' : ''} />
        </button>
      </>}
      tabs={tabs.length > 1 ? <PageTabs items={tabs} active={tabActive} /> : null}
      toolbar={onBoard ? {
        search: { value: search.input, onChange: search.setInput, onClear: () => { search.clear(); touch(); }, placeholder: 'Имя, товар, менеджер, телефон…' },
        quick: [{
          key: 'mine', label: 'Мои задачи', icon: <UserCheck size={16} aria-hidden />, count: null, active: f.mine === '1',
          title: 'Только заказчики с задачами, где вы постановщик, соисполнитель или наблюдатель',
          onToggle: () => { f.setMine(f.mine === '1' ? '' : '1'); touch(); },
        }],
        filters: { content: <>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 sm:hidden">{scope}</div>
          <RepeatFilterFields f={f} data={data} touch={touch} />
        </>, activeCount: f.activeCount, onReset: () => { f.reset(); touch(); } },
        select: canManage && activeView === 'board' ? { active: sel.mode, onToggle: () => (sel.mode ? sel.exit() : sel.setMode(true)), title: 'Выбрать карточки: отметить галочками и поставить задачи, отправить в брак или разобрать всем разом' } : null,
        // Отдел и менеджеры — «чья доска»: на sm+ в общем ряду (владелец 21.10: всё управление — в одну строку), на телефоне —
        // под кнопкой «Фильтры» (решение 08.12: первый экран — карточки).
        extra: <div className="hidden min-w-0 flex-wrap items-center gap-1.5 sm:flex">{scope}</div>,
        extraCount: Number(depts.length > 0) + Number(mgrs.length > 0) + Number(horizon.key !== DEFAULT_HORIZON),
        guideHref: '/repeat-kanban/guide',
        marks: marksPanel.button,
        reset: { visible: anyFilter, onReset: () => { f.reset(); f.setMine(''); search.clear(); touch(); } },
      } : null}
      notices={<>
        {data?.kpi && onBoard && (!kpiHidden || isPhone) && (
          <KpiStrip k={data.kpi} scopeNote={scopeNote} activeTask={f.taskF.length === 1 ? f.taskF[0] : null}
            onTask={tb => { const on = f.taskF.length === 1 && f.taskF[0] === tb; f.setTaskF(on ? [] : [tb]); f.setSort(on ? 'default' : 'task'); touch(); }}
            onJump={(g: ColumnGroup) => { if (activeView !== 'board') goView('board'); setJump(j => ({ key: g, seq: (j?.seq ?? 0) + 1 })); }} />
        )}
        {orphanMode && (
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-[var(--color-warning)]/15 px-3 py-2 text-sm text-[var(--color-text)]">
            <span className="min-w-0 flex-1 basis-60">
              {!meta ? 'Ищу неработающие аккаунты зоны…'
                : !goneIds.length ? 'В вашей зоне нет аккаунтов, отключённых в Битриксе или уволенных Увольнятором.'
                  : <>Доска ничьих: <b>{goneIds.length}</b> {goneIds.length === 1 ? 'аккаунт — отключён в Битриксе или уволен Увольнятором.' : 'аккаунтов — отключены в Битриксе или уволены Увольнятором.'}
                    {' '}«Уходит / объявлен» — в фильтре менеджеров, добавьте сами.</>}
            </span>
            <span className="flex shrink-0 flex-wrap gap-2">
              <button type="button" onClick={() => goView('orphans')} className="min-h-11 rounded-lg bg-[var(--color-accent)] px-3 text-sm font-medium text-white sm:min-h-9">Раздать задачи списком</button>
              <button type="button" onClick={leaveOrphans} className="min-h-11 rounded-lg px-3 text-sm text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] sm:min-h-9">Вся зона</button>
            </span>
          </div>
        )}
        {error && error.status !== 403 && <KanbanNotice tone="error">{error.message}</KanbanNotice>}
        {data?.notice && <KanbanNotice>{data.notice}</KanbanNotice>}
        {/* Поиск ничего не нашёл (17.12, как у больших): сказать прямо и дать сбросить. */}
        {data?.searchEmpty && q && !isFetching && (
          <KanbanNotice>
            <span className="break-words">Ничего не нашлось по «{q}».{data.searchEmpty.horizon ? ' Ищем среди заказчиков выбранного периода — давних найдёт «Все заказчики».' : ''}</span>
            <button type="button" onClick={() => { search.clear(); touch(); }} className="tap-target ml-2 underline">Сбросить поиск</button>
          </KanbanNotice>
        )}
        {(isLoading || (isFetching && !data && !error)) && <KanbanNotice>Собираю доску — первый раз по команде это до полуминуты…</KanbanNotice>}
      </>}
      fitBoard={onBoard}
      side={onBoard ? marksPanel.side : null}
      overlays={<>
        {marksPanel.overlay}
        {sel.mode && <SelectionBar count={sel.selected.size} actions={selActions} onClear={sel.clear} onExit={sel.exit}
          note={selReview.length && selWork.length ? 'Разобрать — только отмеченные «На разборе»; задачи и брак — остальные.' : null} />}
        {colEdit && <CustomColumnModal initial={colEdit === 'new' ? null : colEdit} tagDefs={data?.tagDefs ?? []} scopeQs={scopeQs}
          onClose={() => setColEdit(null)} onSaved={refresh} />}
        {abCol && <AutoBrakModal column={abCol.key} title={abCol.title} tagDefs={data?.tagDefs ?? []} scopeQs={scopeQs}
          showAutoBrak={f.showAb === '1'} onShowAutoBrak={v => f.setShowAb(v ? '1' : '')} onClose={() => setAbCol(null)} onChanged={refresh} />}
        {bulk === 'review' && <BulkReviewModal cards={selReview} onClose={() => setBulk(null)} onDone={bulkDone} />}
        {bulk === 'brak' && <BulkBrakModal cards={selWork} onClose={() => setBulk(null)} onDone={bulkDone} />}
        {bulk === 'tasks' && <BulkTaskModal cards={selWork} loadOf={loadOf} limit={taskLimit} reassign={reassignOpts} onClose={() => setBulk(null)} onDone={bulkDone} />}
        {/^[ckx]\d{1,12}$/.test(cardKey) && (
          <CustomerCardLoader initialTab={(CARD_TABS as readonly string[]).includes(ctab) ? ctab as ClientCardTab : undefined}
            onTabChange={t => setCtab(t === 'overview' ? '' : t)}
            shareUrl={() => window.location.href}
            contactId={cardKey.startsWith('k') ? null : cardKey.slice(1)}
            companyId={cardKey.startsWith('k') ? cardKey.slice(1) : null}
            onClose={() => setOpenCard(null)}
            // Свежая версия карточки после действий (доска перезапросилась) — по ключу заказчика. Карточки нет на доске
            // (ссылка из чата, фильтры другие) — открывается только карточка клиента, без канбан-панели.
            sidePrimary={openCard ? <KanbanPrimary c={openCard} h={sideHandlers} /> : undefined}
            sideActions={openCard ? <BoardExtrasProvider value={extras}><KanbanSideActions c={openCard} h={sideHandlers} /></BoardExtrasProvider> : undefined} />
        )}
        {taskFor && <TaskModal card={taskFor} load={loadOf(taskFor.currentManager?.id ?? taskFor.managerId)} limit={taskLimit} reassign={reassignOpts} onClose={() => setTaskFor(null)} onSaved={refresh} />}
        {reviewFor && <ReviewModal card={reviewFor} reassign={reassignOpts} onClose={() => setReviewFor(null)} onSaved={refresh} />}
        {hideFor && <HideModal card={hideFor} onClose={() => setHideFor(null)} onSaved={refresh} />}
        {hideReqFor && <HideModal card={hideReqFor} request onClose={() => setHideReqFor(null)} onSaved={refresh} />}
        {brakFor && <BrakNowModal card={brakFor} onClose={() => setBrakFor(null)} onSaved={refresh} />}
        {mergeFor && <MergeModal card={mergeFor} onClose={() => setMergeFor(null)} onSaved={refresh} />}
        {checkFor?.task && <TaskCheckModal taskId={checkFor.task.id} title={cardName(checkFor)} state={taskChecks?.[String(checkFor.task.id)]} onClose={() => setCheckFor(null)} />}
        {taskCard?.task && (
          <RepeatTaskDrawer key={taskCard.task.id} card={taskCard} name={cardName(taskCard)} note={notes?.[String(taskCard.task.id)] ?? null} canManage={canManage}
            star={<FavoriteStar marks={marks} taskId={taskCard.task.id} title={cardName(taskCard)} />}
            checkState={data?.aiCounts ? taskChecks?.[String(taskCard.task.id)] ?? { hasCall: false, check: null } : null}
            renderReassign={reassignOpts ? (v, set, req, cur) => <ReassignPicker opts={reassignOpts} currentId={cur.id} currentName={cur.name} value={v} onChange={set} required={req} /> : null}
            stale={!liveTaskCard}
            onReschedule={deadlineAt => setRescheduleFor({ ...taskCard, task: { ...taskCard.task!, deadlineAt } })}
            aside={<BoardExtrasProvider value={extras}><CardFor c={taskCard} h={sideHandlers} /></BoardExtrasProvider>}
            menu={cardMenuItems(taskCard, taskCard.column, { canManage, isOwn: !!viewerId && taskCard.managerId === viewerId, canMerge: handlers.canMerge }).filter(m => m.act !== 'reschedule')}
            onAct={act => handlers.onAct(act as CardAction, taskCard)}
            onClose={() => setTaskParam('')}
            onNoteSaved={() => void qc.invalidateQueries({ queryKey: ['repeat-kanban-card-notes'] })}
            onChanged={decided => { if (decided) setGone(g => new Set(g).add(taskCard.task!.id)); refresh(); }} />
        )}
        {taskParam && data && !taskCard && (
          <div role="status" className="fixed bottom-4 left-1/2 z-40 flex max-w-[calc(100vw-32px)] -translate-x-1/2 items-center gap-2 rounded-lg bg-[var(--color-text)] px-3 py-2 text-[13px] text-[var(--color-bg)] shadow-lg">
            Задачи #{taskParam} нет на доске с текущими фильтрами.
            <button type="button" onClick={() => setTaskParam('')} className="tap-target underline">Закрыть</button>
          </div>
        )}
        <ConfirmDialog open={ask !== null} title={ask?.title ?? ''} description={ask?.text ?? ''} pending={askBusy}
          onCancel={() => setAsk(null)}
          onConfirm={async () => {
            if (!ask) return;
            setAskBusy(true);
            try { await ask.run(); setAsk(null); } catch (e) { setAsk(null); setNotice(e instanceof Error ? e.message : String(e)); }
            finally { setAskBusy(false); }
          }} />
        {notice && (
          <div role="status" className="fixed bottom-4 left-1/2 z-40 flex max-w-[calc(100vw-32px)] -translate-x-1/2 items-start gap-2 rounded-lg bg-[var(--color-text)] px-3 py-2 text-[13px] text-[var(--color-bg)] shadow-lg">
            <span className="min-w-0 break-words">{notice}</span>
            <button type="button" onClick={() => setNotice(null)} aria-label="Скрыть" className="tap-target shrink-0">×</button>
          </div>
        )}
        {rescheduleFor?.task && <RescheduleModal card={rescheduleFor} onClose={() => setRescheduleFor(null)}
          onSaved={() => { refresh(); void qc.invalidateQueries({ queryKey: ['repeat-task-window', rescheduleFor.task!.id] }); }} />}
        {tagsFor && <TagsModal title={cardName(tagsFor)} clientKey={tagsFor.clientKey} managerId={tagsFor.managerId} column={tagsFor.column}
          current={tagsFor.tags ?? []} defs={data?.tagDefs ?? []} onClose={() => setTagsFor(null)} onSaved={refresh} onDefsChanged={refresh} />}
      </>}
    >
      {activeView === 'queue' ? <QueueView onChanged={() => refetch()} />
        : activeView === 'orphans' ? <OrphansView mock={mock ? mockOrphans : null} onChanged={() => refetch()} onBack={() => { if (orph !== '1') { setOrph('1'); setMgrs(goneIds); } goView('board'); }} />
        : activeView === 'analytics' ? (data ? <RepeatKanbanAnalyticsPage embedded /> : null)
          : activeView === 'today' ? (
            <TodayBoard sections={data?.today ?? []} h={handlers} onDragAttempt={onDragAttempt}
              custom={canManage ? {
                hidden: hiddenCols, onAdd: () => setColEdit('new'),
                onEdit: s => setColEdit({ id: s.custom!.id, name: s.title, shared: s.custom!.shared, filters: s.custom!.filters, alert: s.custom!.alert }),
                onChanged: () => { void loadHidden(); refresh(); }, ask: askFn, fail: setNotice,
              } : null} />
          ) : data && !(orphanMode && !mgrs.length) ? (
            <RepeatBoardView data={data} h={handlers} select={select} jumpTo={jump} onDragAttempt={onDragAttempt}
              onMore={k => setLimits(l => ({ ...l, [k]: (l[k] ?? PAGE) + PAGE }))} />
          ) : null}
    </KanbanPage>
    </BoardExtrasProvider>
  );
}

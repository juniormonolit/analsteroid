'use client';
// Раздел «Задачник» (/tasker, ai_docs/fresh_docs/TASKER_SPEC.md): три вида — Доска / Неделя / Сегодня —
// с общим фильтром и карточкой задачи в Drawer; вкладка «Обучения» ведёт на /tasker/trainings (сессия D),
// «Собрания» — на /tasker/meetings (регулярные собрания, features/tasker/meetings).
// Данные — GET /api/tasker/tasks (view, from/to, фильтр), смена статуса — PATCH /api/tasker/tasks/:id
// с оптимистичным переносом и откатом. Вид, неделя, фильтр и открытая задача — в URL.
// ?mock=1 в dev — моковые данные без API.
// С 08.12 (ТЗ «единый канбан», этап 2) — на общем каркасе components/kanban: KanbanPage (поиск, быстрые фильтры
// «Ждёт контроля · Новое · Просрочено · Мои», «Фильтры» в поповере, «Выбрать», «Как работать?»), доска — KanbanBoard,
// массовые «Принять / На доработку / Перенести срок» — тем же PATCH по одной задаче (board/MassActions.tsx).
// Поиск и быстрые фильтры — на клиенте по уже загруженным задачам (≤ 2000), их видят и «Неделя», и «Сегодня».
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { AlarmClock, ChevronLeft, ChevronRight, Eye, Plus, User } from 'lucide-react';
import { boolParam, enumParam, stringParam, useUrlState } from '@/lib/hooks/useUrlState';
import { useStickyHref } from '@/lib/hooks/useStickyParams';
import { useIsTouch } from '@/lib/hooks/useMediaQuery';
import { useOpenTask, useTaskSeen } from '@/components/kanban/useOpenTask';
import { useDebouncedSearch } from '@/components/kanban/useDebouncedSearch';
import { useSelection } from '@/components/kanban/useSelection';
import { KanbanNotice, KanbanPage, type QuickFilter } from '@/components/kanban/KanbanPage';
import { SelectionBar } from '@/components/kanban/SelectionBar';
import type { KanbanColumn } from '@/components/kanban/KanbanBoard';
import type { MenuItem } from '@/components/kanban/ColumnHeader';
import { MAX_CUSTOM_COLUMNS } from '@/components/kanban/CustomColumns';
import type { TaskerGroup, TaskerTask, TaskerTasksResponse, TaskerView } from '../../types';
import { TASKER_GROUPS, TASKER_GROUP_LABELS, defaultGroup, isOpenForCount } from '../../executorGroup';
import { TASKS_KEY, patchTask, useMockFlag, useTaskerFilters, useTaskerMetrics, useTaskerTaskById, useTaskerTasks } from './api';
import { addDays, fmtD, isOverdue, mondayOf, todayMsk, type MoveTarget } from './format';
import { TaskerCreatorSelect, TaskerExecutorSelect, TaskerFilterFields, TaskerRopSelect, taskGroupPerson, taskerFilterCount } from './TaskerFilters';
import { TabStrip } from './TabStrip';
import { TaskDrawer } from './TaskDrawer';
import { CreateTaskDrawer } from '../create/CreateTaskDrawer';
import { TaskerBoard, columnSum, type BoardLayout } from '../board/TaskerBoard';
import { MASS_ELIGIBLE, MASS_LABEL, MassActionModal, type MassKind } from '../board/MassActions';
import { TaskerColumnModal, describeColumn, matchColumn, useTaskerColumns, type TaskerColumn } from '../board/customColumns';
import { TaskerWeek } from '../week/TaskerWeek';
import { TaskerToday } from '../today/TaskerToday';
import { useCanManageTemplates } from '../templates/useCanManageTemplates';
import { useCanAssignTasks } from '../create/useCanAssignTasks';
import { TaskerAnalyticsView } from '../analytics/TaskerAnalyticsView';

const VIEWS = ['board', 'week', 'today'] as const;
/** Виды страницы: три вида задач + «Аналитика» (ТЗ 08.12 «единый канбан», решения владельца п.2; как ?view=analytics у БЧ). */
const PAGE_VIEWS = [...VIEWS, 'analytics'] as const;
type PageView = (typeof PAGE_VIEWS)[number];
const LAYOUTS = ['days', 'status'] as const;
const LAYOUT_LABELS: Record<BoardLayout, string> = { days: 'По дням', status: 'По статусам' };
const VIEW_LABELS: Record<TaskerView, string> = { board: 'Доска', week: 'Неделя', today: 'Сегодня' };
const TASKER_STICKY = ['rop', 'manager', 'metric', 'mine', 'tab', 'ropExec', 'logist', 'creator'] as const;
const tabCls = (on: boolean) => `inline-flex min-h-10 items-center gap-1 rounded-md px-3 text-sm ${on ? 'bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`;
const BTN = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 text-sm text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]';
/** Быстрые фильтры (в адресе): ждёт контроля · новое · просрочено · мои. */
const QUICK = ['ctl', 'fresh', 'overdue', 'my'] as const;
type Quick = (typeof QUICK)[number];

/**
 * Вкладки раздела. В TaskerPage виды переключаются на месте (onSelect); без onSelect (страница
 * /tasker/trainings) — ссылками на /tasker?view=….
 */
export function TaskerTabs({ active, onSelect }: { active: PageView | 'trainings' | 'meetings' | 'templates' | 'polls'; onSelect?: (v: PageView) => void }) {
  const canTemplates = useCanManageTemplates();
  // «Аналитика» — тем, кто ставит задачи (action.tasker.assign — то же право, что у GET /api/tasker/analytics).
  const canAnalytics = useCanAssignTasks();
  // Фильтр (РОП, менеджер, метрика, «мои») переживает переход в «Собрания/Обучения/Шаблоны» и обратно (правка владельца 01.12).
  const withFilters = useStickyHref('tasker', TASKER_STICKY);
  // Лента без переноса (правило 12; раньше на 375/768 вкладки уезжали во вторую строку).
  const tab = (key: string, on: boolean, label: string, href: string) => onSelect && (PAGE_VIEWS as readonly string[]).includes(key) ? (
    <button key={key} type="button" data-tab-key={key} aria-current={on ? 'page' : undefined} onClick={() => onSelect(key as PageView)} className={`${tabCls(on)} shrink-0`}>{label}</button>
  ) : (
    <Link key={key} href={withFilters(href)} data-tab-key={key} aria-current={on ? 'page' : undefined} className={`${tabCls(on)} shrink-0`}>{label}</Link>
  );
  return (
    <TabStrip activeKey={active} ariaLabel="Вид Задачника" className="w-fit rounded-lg border border-[var(--color-border)]" innerClassName="gap-1 p-0.5">
      {VIEWS.map(v => tab(v, active === v, VIEW_LABELS[v], v === 'board' ? '/tasker' : `/tasker?view=${v}`))}
      {tab('meetings', active === 'meetings', 'Собрания', '/tasker/meetings')}
      {tab('trainings', active === 'trainings', 'Обучения', '/tasker/trainings')}
      {/* На самой странице шаблонов вкладка видна сразу — иначе она «впрыгивала» после загрузки сессии. */}
      {(canTemplates || active === 'templates') && tab('templates', active === 'templates', 'Шаблоны', '/tasker/templates')}
      {/* Опросы после собраний (ТЗ 30.11 п.8) — те же админы+, что и шаблоны. */}
      {(canTemplates || active === 'polls') && tab('polls', active === 'polls', 'Опросы собраний', '/tasker/polls')}
      {/* «Аналитика» (ТЗ 08.12 «единый канбан», решения владельца п.2) — как у больших чеков, ?view=analytics. */}
      {(canAnalytics || active === 'analytics') && tab('analytics', active === 'analytics', 'Аналитика', '/tasker?view=analytics')}
    </TabStrip>
  );
}

function replaceTask(d: TaskerTasksResponse | undefined, t: TaskerTask): TaskerTasksResponse | undefined {
  return d && { ...d, tasks: d.tasks.map(x => (x.id === t.id ? t : x)) };
}

const QUICK_TEST: Record<Quick, (t: TaskerTask, now: number) => boolean> = {
  ctl: t => t.status === 'review',
  fresh: t => !!t.fresh?.kinds.length,
  overdue: (t, now) => isOverdue(t, now),
  my: t => !!t.mine,
};

export function TaskerPage({ canAssign }: { canAssign: boolean }) {
  const qc = useQueryClient();
  const mock = useMockFlag();
  const isTouch = useIsTouch();
  const [pageView, setView] = useUrlState('view', { ...enumParam(PAGE_VIEWS, 'board'), mode: 'push' });
  // «Аналитика» без права — доска (ссылка от коллеги-РОПа у менеджера); данные задач — те же, что у доски (окно задачи).
  const analytics = pageView === 'analytics' && canAssign;
  const view: TaskerView = pageView === 'analytics' ? 'board' : pageView;
  const [weekParam, setWeek] = useUrlState('week', stringParam(''));
  // Доска: «по дням» — рабочий вид исполнителя (собрание 30.11, п.1), «по статусам» — прежняя аналитика (замер вырос/не вырос).
  const [layout, setLayout] = useUrlState('layout', enumParam(LAYOUTS, 'days'));
  const f = useTaskerFilters();
  const [q, setQ] = useUrlState('q', stringParam(''));
  const search = useDebouncedSearch(q, setQ, { syncFromUrl: true });
  const [qCtl, setCtl] = useUrlState('ctl', boolParam(false));
  const [qFresh, setFresh] = useUrlState('fresh', boolParam(false));
  const [qOverdue, setOverdue] = useUrlState('overdue', boolParam(false));
  const [qMy, setMy] = useUrlState('my', boolParam(false));
  const quickOn: Record<Quick, boolean> = { ctl: qCtl, fresh: qFresh, overdue: qOverdue, my: qMy };
  const quickSet: Record<Quick, (v: boolean) => void> = { ctl: setCtl, fresh: setFresh, overdue: setOverdue, my: setMy };

  const today = todayMsk();
  const monday = /^\d{4}-\d{2}-\d{2}$/.test(weekParam) ? mondayOf(weekParam) : mondayOf(today);
  const range = view === 'week' ? { from: monday, to: addDays(monday, 4) } : view === 'today' ? { from: today, to: today } : null;

  // Поиск — на сервере (встреча 17.12, features/tasker/search.ts): товары, адрес, телефон клиента в ответ не приходят.
  // «Выполнено за 7/30/90 дней» (отзыв Попова 21.12) — на сервере, отсечка «Очистить «Выполнено»» тогда не действует.
  const [doneDays, setDoneDays] = useUrlState('done', stringParam(''));
  const { data, error, isLoading, isFetching, refetch, queryKey } = useTaskerTasks(view, range, f, mock, q, doneDays);
  const metrics = useTaskerMetrics(mock);
  const metricList = useMemo(() => metrics.data?.metrics ?? [], [metrics.data]);

  // ── Постановщик (встреча 17.12: «кому я вообще ставил, выбираю Осипова») → вкладки → быстрые фильтры ──
  // Найденное сервером (?q=) делим дальше на клиенте; постановщик — во всех вкладках сразу и в их счётчиках.
  const [creator, setCreator] = useUrlState('creator', stringParam(''));
  const searched = useMemo(() => {
    const all = data?.tasks ?? [];
    return creator ? all.filter(t => String(t.creator.id) === creator) : all;
  }, [data, creator]);
  // ── Вкладки «на ком задача» (собрание 17.12): Менеджеры / РОПы / Логистика, в адресе ?tab=. Без ?tab= —
  // «Менеджеры», а если все задачи пользователя в одной вкладке — она. Видимость не меняется: делим то, что пришло.
  const [tabParam, setTabParam] = useUrlState('tab', { ...stringParam(''), mode: 'push' });
  const autoGroup = useMemo(() => defaultGroup((data?.tasks ?? []).map(t => t.group)), [data]);
  const group: TaskerGroup = (TASKER_GROUPS as readonly string[]).includes(tabParam) ? tabParam as TaskerGroup : autoGroup;
  // Исполнитель вкладки (17.12, «хочу выбрать логиста»): у каждой вкладки свой. «Менеджеры» — прежний ?manager=
  // (фильтрует сервер), «РОПы» — ?ropExec=, «Логистика» — ?logist= (на клиенте, по человеку вкладки — groupPersonId).
  // Учитывается в счётчике своей вкладки, в колонках и в быстрых фильтрах; сбрасывается общей «Сбросить».
  const [ropExec, setRopExec] = useUrlState('ropExec', stringParam(''));
  const [logist, setLogist] = useUrlState('logist', stringParam(''));
  const clientExec: Record<TaskerGroup, string> = { managers: '', rops: ropExec, logistics: logist };
  const execOf: Record<TaskerGroup, { value: string; onChange: (v: string) => void }> = {
    managers: { value: f.manager, onChange: f.setManager },
    rops: { value: ropExec, onChange: setRopExec },
    logistics: { value: logist, onChange: setLogist },
  };
  const groupCounts = useMemo(() => {
    const c: Record<TaskerGroup, number> = { managers: 0, rops: 0, logistics: 0 };
    for (const t of searched) {
      const g = t.group ?? 'managers';
      if (isOpenForCount(t.status) && (!clientExec[g] || taskGroupPerson(t, g) === clientExec[g])) c[g]++;
    }
    return c;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searched, ropExec, logist]);
  const inGroup = useMemo(() => searched.filter(t => (t.group ?? 'managers') === group && (!clientExec[group] || taskGroupPerson(t, group) === clientExec[group])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [searched, group, ropExec, logist]);
  const now = Date.now();
  const quickCounts = useMemo(() => {
    const c: Record<Quick, number> = { ctl: 0, fresh: 0, overdue: 0, my: 0 };
    const n = Date.now();
    for (const t of inGroup) for (const k of QUICK) if (QUICK_TEST[k](t, n)) c[k]++;
    return c;
  }, [inGroup]);
  const tasks = useMemo(() => {
    const on = QUICK.filter(k => quickOn[k]);
    if (!on.length) return inGroup;
    const n = Date.now();
    return inGroup.filter(t => on.every(k => QUICK_TEST[k](t, n)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inGroup, qCtl, qFresh, qOverdue, qMy]);
  // Обучения, разборы и собрания в «Неделе»/«Сегодня» — про продажи: во вкладке «Логистика» их не показываем.
  const salesExtras = group !== 'logistics';

  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  const [busy, setBusy] = useState(false);
  // doneNote — «Что сделано» (обязательно при завершении, форма в карточке). true — сервер принял.
  // rethrow — вызов из окна задачи: ошибку показывает само окно / его диалог (владелец 09.12: красный текст тоста
  // оказывался ПОД затемнением диалога «Сдать на проверку» и не читался). С доски (перетаскивание) — тост, как было.
  // Свежая задача из ответа — и в открытое окно (useOpenTask.update): ушла из выдачи фильтра — окно не держит старый снимок.
  const openUpdate = useRef<(t: TaskerTask) => void>(() => {});
  const move = useCallback(async (t: TaskerTask, status: MoveTarget, doneNote?: string, rethrow = false): Promise<boolean> => {
    if (t.status === status) return true;
    await qc.cancelQueries({ queryKey });
    const prev = qc.getQueryData<TaskerTasksResponse>(queryKey);
    qc.setQueryData<TaskerTasksResponse>(queryKey, d => replaceTask(d, { ...t, status }));
    if (mock) return true;
    setBusy(true);
    try {
      const fresh = await patchTask(t.id, { status, ...(doneNote ? { doneNote } : {}) });
      qc.setQueryData<TaskerTasksResponse>(queryKey, d => replaceTask(d, fresh));
      openUpdate.current(fresh);
      qc.invalidateQueries({ queryKey: [TASKS_KEY] });
      return true;
    } catch (e) {
      qc.setQueryData(queryKey, prev);
      if (rethrow) throw e;
      setToast(`Не удалось сменить статус задачи «${t.kind === 'deal' ? `Сделка #${t.dealId ?? '?'}` : t.metricLabel}» (${t.manager.name}): ${e instanceof Error ? e.message : String(e)}`);
      return false;
    } finally {
      setBusy(false);
    }
  }, [qc, queryKey, mock]);

  // Открытая задача — в URL (?task=, push), держим последний снимок, если после фильтра её не стало в выдаче
  // (общий хук канбанов components/kanban/useOpenTask).
  // Задачи нет на доске (из «Аналитики»: итог старше 60 дней) — дочитываем её отдельно (?ids=).
  const [taskParam] = useUrlState('task', stringParam(''));
  const wantId = Number(taskParam) || null;
  const missingId = wantId && data && !data.tasks.some(t => t.id === wantId) ? wantId : null;
  const orphan = useTaskerTaskById(missingId, mock);
  const findOpen = useCallback((id: number) => data?.tasks.find(t => t.id === id) ?? (orphan.data?.id === id ? orphan.data : null), [data, orphan.data]);
  const { openTask, onOpen, close: closeTask, update: updateOpen } = useOpenTask(findOpen);
  openUpdate.current = updateOpen;
  const orphanGone = missingId !== null && orphan.isFetched && !orphan.data && !orphan.isFetching ? (
    <KanbanNotice>
      Задача №{missingId} недоступна: её нет или она вне вашей видимости. <button type="button" onClick={closeTask} className="underline">Скрыть</button>
    </KanbanNotice>
  ) : null;
  // «Новое»: открыли — отметить просмотренной (POST …/seen, миграция 323), точку с карточки снять сразу; прошлая
  // отметка — для разделителя «новое с прошлого раза» в ленте окна.
  const lastSeenAt = useTaskSeen(openTask, {
    url: mock ? null : id => `/api/tasker/tasks/${id}/seen`,
    initial: t => t.fresh?.since ?? null,
    onMark: t => { if (t.fresh) qc.setQueryData<TaskerTasksResponse>(queryKey, d => replaceTask(d, { ...t, fresh: null })); },
  });

  const [createOpen, setCreateOpen] = useState(false);

  // ── «Выбрать» и массовые действия: только тем, кто ставит задачи (у остальных и одиночных «Принять» нет) ──
  const selection = useSelection<TaskerTask>(useCallback((t: TaskerTask) => t.id, []), canAssign);
  const { mode: selectMode, setMode: setSelectMode, exit: exitSelect, selected, clear: clearSelect, select } = selection;
  const [mass, setMass] = useState<{ kind: MassKind; tasks: TaskerTask[] } | null>(null);
  const selectedList = useMemo(() => [...selected.values()], [selected]);
  const eligible = (k: MassKind, list: TaskerTask[]) => list.filter(MASS_ELIGIBLE[k]).length;

  const menuFor = useCallback((t: TaskerTask): MenuItem[] => {
    const items: MenuItem[] = [];
    for (const k of ['accept', 'return', 'deadline'] as MassKind[]) if (MASS_ELIGIBLE[k](t)) items.push({ label: `${MASS_LABEL[k]}…`, onClick: () => setMass({ kind: k, tasks: [t] }) });
    items.push({
      label: 'Скопировать ссылку',
      onClick: () => { void navigator.clipboard?.writeText(`${window.location.origin}/tasker?task=${t.id}`).catch(() => {}); },
    });
    return items;
  }, []);

  // ── Свои колонки ──
  const custom = useTaskerColumns(mock);
  const [colEdit, setColEdit] = useState<TaskerColumn | 'new' | null>(null);
  const customColumns = useMemo<KanbanColumn<TaskerTask>[]>(() => custom.cols.map(c => {
    const items = tasks.filter(t => matchColumn(t, c.filters, now)).sort((a, b) => a.deadline.localeCompare(b.deadline));
    return {
      key: `custom:${c.id}`, title: c.name, hint: describeColumn(c.filters, metricList), color: 'var(--color-accent)', custom: true, items,
      sum: columnSum(items), emptyText: 'Сейчас под условия ничего не подходит.',
      menu: [{ label: 'Изменить условия…', onClick: () => setColEdit(c) }],
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [custom.cols, tasks, metricList]);

  const filterCount = taskerFilterCount(f);
  const anyQuick = QUICK.some(k => quickOn[k]);
  const resetAll = () => { f.reset(); setRopExec(''); setLogist(''); setCreator(''); search.clear(); for (const k of QUICK) quickSet[k](false); };
  const anyExec = !!(f.manager || ropExec || logist || creator);

  const quick: QuickFilter[] = [
    { key: 'ctl', label: 'Ждёт контроля', icon: <Eye size={14} aria-hidden />, count: data ? quickCounts.ctl : null, active: qCtl, onToggle: () => setCtl(!qCtl), title: 'Исполнитель сдал — принять или вернуть' },
    { key: 'fresh', label: 'Новое', dot: true, count: data ? quickCounts.fresh : null, active: qFresh, onToggle: () => setFresh(!qFresh), title: 'Что изменилось с вашего прошлого открытия задачи' },
    { key: 'overdue', label: 'Просрочено', icon: <AlarmClock size={14} aria-hidden />, count: data ? quickCounts.overdue : null, active: qOverdue, onToggle: () => setOverdue(!qOverdue) },
    { key: 'my', label: 'Мои', icon: <User size={14} aria-hidden />, count: data ? quickCounts.my : null, active: qMy, onToggle: () => setMy(!qMy), title: 'Вы исполнитель или постановщик' },
  ];

  const lead = view === 'board' ? (
    <div className="flex shrink-0 rounded-lg border border-[var(--color-border)] p-0.5" role="group" aria-label="Колонки доски">
      {LAYOUTS.map(l => (
        <button key={l} type="button" aria-pressed={layout === l} onClick={() => setLayout(l)} className={tabCls(layout === l)}>{LAYOUT_LABELS[l]}</button>
      ))}
    </div>
  ) : view === 'week' ? (
    // Неделя — в строке фильтров, а не рядом с вкладками: вкладки не прыгают при переключении вида (аудит 23.11, п.35).
    <div className="flex min-w-0 items-center gap-1" role="group" aria-label="Неделя">
      <button type="button" onClick={() => setWeek(addDays(monday, -7))} aria-label="Предыдущая неделя" className={BTN}><ChevronLeft size={16} /></button>
      <button type="button" onClick={() => setWeek('')} disabled={monday === mondayOf(today)} className={`${BTN} tabular-nums disabled:opacity-100`}>
        {fmtD(monday)}–{fmtD(addDays(monday, 4))}
      </button>
      <button type="button" onClick={() => setWeek(addDays(monday, 7))} aria-label="Следующая неделя" className={BTN}><ChevronRight size={16} /></button>
    </div>
  ) : null;

  // Поиск ничего не нашёл — своё сообщение с запросом (встреча 17.12), а не «задач нет».
  const searchEmpty = data && !!q.trim() && tasks.length === 0;
  const empty = data && !q.trim() && data.tasks.length === 0 && data.sessions.length === 0 && data.trainings.length === 0 && !(data.meetings?.length);
  const narrowedEmpty = data && !empty && !searchEmpty && tasks.length === 0 && (anyQuick || !!clientExec[group] || !!creator);
  const groupEmpty = data && !empty && !searchEmpty && !narrowedEmpty && inGroup.length === 0 && !anyQuick;

  // Без ленты (правило 12): три вкладки — на телефоне равной сеткой в ряд, шире — обычный ряд.
  const groupTabs = !analytics && (
    <div role="tablist" aria-label="На ком задача" className="grid min-w-0 grid-cols-3 gap-1.5 sm:flex sm:flex-wrap">
      {TASKER_GROUPS.map(g => {
        const on = g === group;
        return (
          <button key={g} type="button" role="tab" aria-selected={on} data-tab-key={g}
            onClick={() => { if (selectMode) clearSelect(); setTabParam(g); }}
            className={`inline-flex min-h-11 min-w-0 items-center justify-center gap-0.5 rounded-lg border px-1 text-[12.5px] sm:gap-1.5 sm:px-3 sm:text-sm ${on
              ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-text-inverse)]'
              : 'border-[var(--color-border)] bg-[var(--color-bg-surface)] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`}>
            <span className="min-w-0 truncate">{TASKER_GROUP_LABELS[g]}</span>
            {data && (
              <span title="Открытых задач: новые, в работе, ждут контроля"
                className={`shrink-0 rounded-full px-1 text-[11px] tabular-nums sm:px-1.5 sm:text-[12px] ${on ? 'bg-[var(--color-text-inverse)]/20' : 'bg-[var(--color-bg-hover)] text-[var(--color-text-secondary)]'}`}>
                {groupCounts[g]}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );

  return (
    <KanbanPage
      title="Задачник"
      updating={isFetching && !!data}
      mock={mock}
      fitBoard={view === 'board' && !analytics}
      headerRight={canAssign && (
        <button type="button" onClick={() => setCreateOpen(true)}
          className="ml-auto inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-[var(--color-accent)] px-4 text-sm font-medium text-[var(--color-text-inverse)] hover:bg-[var(--color-accent-hover)]">
          <Plus size={16} aria-hidden /> Новая задача
        </button>
      )}
      tabs={<>
        <TaskerTabs active={analytics ? 'analytics' : view} onSelect={v => { if (v === 'analytics') exitSelect(); setView(v); }} />
        {groupTabs}
      </>}
      toolbar={analytics ? null : {
        lead,
        search: { value: search.input, onChange: search.setInput, onClear: search.clear, placeholder: 'Что угодно: заказчик, товар, адрес, телефон, №' },
        quick,
        filters: { content: <TaskerFilterFields f={f} metrics={metricList} />, activeCount: filterCount, onReset: () => { f.setMetric(''); f.setMine(''); } },
        // Список «Все РОПы» (команда РОПа, ?rop=) — про менеджеров; в «РОПах»/«Логистике» он только мешал бы исполнителю
        // вкладки — там прячем (включённый — оставляем, чтобы было видно и можно снять).
        extra: <>
          {(group === 'managers' || f.rop) && <TaskerRopSelect f={f} data={data} />}
          <TaskerExecutorSelect key={group} group={group} exec={execOf[group]} data={data} mock={mock} />
          <TaskerCreatorSelect tasks={data?.tasks.filter(t => (t.group ?? 'managers') === group)} value={creator} onChange={setCreator} />
        </>,
        extraCount: (f.rop ? 1 : 0) + (execOf[group].value ? 1 : 0) + (creator ? 1 : 0),
        select: canAssign && view === 'board' ? { active: selectMode, onToggle: () => (selectMode ? exitSelect() : setSelectMode(true)), title: 'Выбрать задачи для массовых действий' } : null,
        guideHref: '/tasker/guide',
        reset: { visible: filterCount > 0 || !!f.rop || anyExec || anyQuick || !!q, onReset: resetAll },
      }}
      notices={analytics ? orphanGone : <>
        {orphanGone}
        {error && (
          <KanbanNotice tone="error">
            {error.status === 403 ? 'Недостаточно прав для Задачника.' : error.message}
            {error.status !== 403 && <button type="button" onClick={() => refetch()} className="ml-2 underline">Повторить</button>}
          </KanbanNotice>
        )}
        {isLoading && !data && !error && <KanbanNotice>Загружаю задачи…</KanbanNotice>}
        {empty && (
          <KanbanNotice>
            {f.active ? 'По фильтру задач нет.' : canAssign ? 'Задач пока нет. Поставьте первую — кнопкой «Новая задача» или из отчёта «По менеджерам».' : 'Задач пока нет.'}
          </KanbanNotice>
        )}
        {groupEmpty && (
          <KanbanNotice>Во вкладке «{TASKER_GROUP_LABELS[group]}» задач нет.</KanbanNotice>
        )}
        {searchEmpty && (
          <KanbanNotice>
            Ничего не нашлось по «{q.trim()}»{anyQuick || clientExec[group] || creator || f.active ? ' с выбранными фильтрами' : ''}.{' '}
            <button type="button" onClick={search.clear} className="underline">Сбросить поиск</button>
            {(anyQuick || clientExec[group] || creator || f.active) && <> · <button type="button" onClick={resetAll} className="underline">Сбросить всё</button></>}
          </KanbanNotice>
        )}
        {narrowedEmpty && (
          <KanbanNotice>
            По {clientExec[group] || creator ? 'выбранным людям и ' : ''}быстрым фильтрам задач нет. <button type="button" onClick={resetAll} className="underline">Сбросить</button>
          </KanbanNotice>
        )}
      </>}
      overlays={<>
        {openTask && (
          <TaskDrawer task={openTask} mock={mock} busy={busy} lastSeenAt={lastSeenAt} canAssign={canAssign}
            onClose={closeTask} onStatus={(t, s, note) => move(t, s, note, true)} />
        )}
        {canAssign && (
          <CreateTaskDrawer open={createOpen}
            onClose={() => setCreateOpen(false)}
            onCreated={() => { if (!mock) qc.invalidateQueries({ queryKey: [TASKS_KEY] }); }}
            managerIds={f.manager ? [f.manager] : undefined} metricId={f.metric || undefined} />
        )}
        {selectMode && view === 'board' && !analytics && (
          <SelectionBar count={selected.size} onClear={clearSelect} onExit={exitSelect}
            note={selected.size ? `Подходит: принять — ${eligible('accept', selectedList)}, на доработку — ${eligible('return', selectedList)}, перенести срок — ${eligible('deadline', selectedList)}` : 'Отметьте карточки галочками или «выбрать все» в шапке колонки'}
            actions={(['accept', 'return', 'deadline'] as MassKind[]).map(k => ({
              key: k, label: MASS_LABEL[k], tone: k === 'accept' ? 'primary' as const : 'default' as const,
              disabled: !eligible(k, selectedList), onClick: () => setMass({ kind: k, tasks: selectedList }),
            }))} />
        )}
        {mass && (
          <MassActionModal kind={mass.kind} tasks={mass.tasks} mock={mock} onClose={() => setMass(null)}
            onDone={() => { setMass(null); if (mass.tasks.length > 1) exitSelect(); }} />
        )}
        {colEdit && (
          <TaskerColumnModal initial={colEdit === 'new' ? null : colEdit} tasks={tasks} metrics={metricList}
            onSave={async c => { await custom.save(c); setColEdit(null); }}
            onDelete={async id => { await custom.remove(id); setColEdit(null); }}
            onClose={() => setColEdit(null)} />
        )}
        {toast && (
          <div role="alert" className="fixed bottom-4 left-1/2 z-50 w-max max-w-[calc(100vw-32px)] -translate-x-1/2 rounded-lg bg-[var(--color-negative)] px-4 py-3 text-sm text-[var(--color-text-inverse)] shadow-lg">
            {toast}
          </div>
        )}
      </>}
    >
      {analytics ? (
        <TaskerAnalyticsView mock={mock} />
      ) : data && (view === 'board' ? (
        <TaskerBoard tasks={tasks} dragEnabled={!isTouch && !selectMode} onOpen={onOpen} onMove={move} layout={layout}
          select={select} menuFor={menuFor}
          custom={{ columns: customColumns, onAdd: () => setColEdit('new'), addDisabled: custom.cols.length >= MAX_CUSTOM_COLUMNS }}
          done={{ clearedAt: data.doneClearedAt ?? null, days: doneDays, onDays: setDoneDays }}
          onReview={(t, k) => setMass({ kind: k, tasks: [t] })} />
      ) : view === 'week' ? (
        <TaskerWeek monday={monday} tasks={tasks} sessions={salesExtras ? data.sessions : []} trainings={salesExtras ? data.trainings : []} meetings={salesExtras ? data.meetings ?? [] : []} onOpen={onOpen} />
      ) : (
        <TaskerToday tasks={tasks} sessions={salesExtras ? data.sessions : []} trainings={salesExtras ? data.trainings : []} meetings={salesExtras ? data.meetings ?? [] : []} onOpen={onOpen} />
      ))}
    </KanbanPage>
  );
}

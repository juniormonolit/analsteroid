'use client';
// «Мои задачи» (/my) 2.0, итерация 1 (my-tasks-2.0-concept.md, раздел 12 п.1) — раздел на общем каркасе канбанов
// (KanbanPage во всю ширину) вместо узкой колонки «Фокуса». Вкладки (PageTabs): День · Доска · Список · Команда (руководителю).
// Главный вид по роли (решение владельца №1): менеджеру — «День», руководителю (зона шире себя) — «Доска».
// Всё состояние — в адресе: ?view=day|board|list|team&person=<bitrixId>&task=<id>
//   доска: &layout=status &group=project|creator|none &f=<быстрые фильтры через запятую> &q=<поиск>;
//   день:  &day=YYYY-MM-DD;  список: &q=&state=&roles=&groups=&overdue=1 (как раньше).
// Старые ссылки ?tab=all|dept|focus понимаются. person — чужие задачи на чтение (только в зоне руководителя, сервер проверяет).
// Итерация 1 — только чтение: действия, перетаскивание и «Разбор завалов» — итерация 2 (MVP-2 ветки my-tasks-mvp2).
import { useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { AlarmClock, Archive, Briefcase, Clock3, Eye, Flame, HandHelping, HelpCircle, Search, Send, Star, User, X } from 'lucide-react';
import Link from 'next/link';
import { BTN_IDLE, KanbanNotice, KanbanPage, PageTabs, type QuickFilter } from '@/components/kanban/KanbanPage';
import type { DragAttempt } from '@/components/kanban/KanbanBoard';
import { SearchSelect } from '@/components/ui/SearchSelect';
import { SearchMultiSelect } from '@/components/ui/SearchMultiSelect';
import { useAppMode } from '@/lib/hooks/useAppMode';
import type { AllResponse, BoardResponse, DeptResponse, DeptRow, MyRole } from '../engine/types';
import type { BoardItem, RoleGroup } from '../engine/board';
import { DEFAULT_EST_MIN, WORK_DAY_MIN } from '../engine/board';
import { MyTaskOverlay } from './MyTaskOverlay';
import { BoardView, GROUP_LABEL, type BoardGrouping, type BoardLayout } from './BoardView';
import { DayView } from './DayView';
import { ROLE_LABEL, STATUS_LABEL, SyncBanner, TaskRow } from './shared';

type View = 'day' | 'board' | 'list' | 'team';

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error ?? `Ошибка ${r.status}`);
  return j as T;
}

const QUICK_KEYS = ['mine', 'delegated', 'help', 'watch', 'overdue', 'stale', 'deal', 'important', 'nodeadline', 'backlog'] as const;
type QuickKey = typeof QUICK_KEYS[number];
const ROLE_CHIPS: RoleGroup[] = ['mine', 'delegated', 'help', 'watch'];
const DEFAULT_GROUPS: RoleGroup[] = ['mine', 'delegated', 'help'];

const GROUPING_OPTIONS = [
  { value: 'role', label: 'Группы: по моей роли' }, { value: 'project', label: 'Группы: по проекту' },
  { value: 'creator', label: 'Группы: по постановщику' }, { value: 'none', label: 'Без групп' },
];

export function MyTasksPage({ canDept, hasBitrixId }: { canDept: boolean; hasBitrixId: boolean }) {
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const legacy = sp.get('tab');
  const raw = sp.get('view') ?? (legacy === 'all' ? 'list' : legacy === 'dept' ? 'team' : null);
  const view: View = raw === 'day' || raw === 'board' || raw === 'list' ? raw : raw === 'team' && canDept ? 'team' : canDept ? 'board' : 'day';
  const person = sp.get('person');
  const taskId = Number(sp.get('task')) || null;
  const layout: BoardLayout = sp.get('layout') === 'status' ? 'status' : 'deadline';
  const groupingRaw = sp.get('group');
  const grouping: BoardGrouping = groupingRaw === 'project' || groupingRaw === 'creator' || groupingRaw === 'none' ? groupingRaw : 'role';
  const quick = new Set((sp.get('f') ?? '').split(',').filter((x): x is QuickKey => (QUICK_KEYS as readonly string[]).includes(x)));
  const q = sp.get('q') ?? '';
  const [drag, setDrag] = useState<string | null>(null);

  const setParams = (patch: Record<string, string | null>) => {
    const p = new URLSearchParams(sp.toString());
    p.delete('tab');
    for (const [k, v] of Object.entries(patch)) { if (v == null || v === '') p.delete(k); else p.set(k, v); }
    const s = p.toString();
    router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false });
  };
  const toggleQuick = (k: QuickKey) => {
    const n = new Set(quick);
    if (n.has(k)) n.delete(k); else n.add(k);
    setParams({ f: [...n].join(',') || null });
  };
  const defaultView: View = canDept ? 'board' : 'day';
  const goView = (v: View) => setParams({ view: v === defaultView ? null : v, ...(v === 'team' ? { person: null } : {}), q: null });

  const needBoard = (view === 'day' || view === 'board') && (hasBitrixId || !!person);
  const board = useQuery<BoardResponse>({
    queryKey: ['my-tasks', 'board', person ?? 'me'],
    queryFn: () => getJson(`/api/my-tasks/board${person ? `?person=${encodeURIComponent(person)}` : ''}`),
    staleTime: 60_000, refetchInterval: 3 * 60_000, enabled: needBoard,
  });
  const now = useMemo(() => Date.now(), [board.dataUpdatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const items = useMemo(() => board.data?.items ?? [], [board.data]);

  // Фильтр доски: роли (по умолчанию — без «Наблюдаю»), остальные чипы — «И», поиск по названию и №.
  const filtered = useMemo(() => {
    const roles = ROLE_CHIPS.filter(r => quick.has(r));
    const allowed = new Set<RoleGroup>(roles.length ? roles : DEFAULT_GROUPS);
    const needle = q.trim().toLowerCase();
    return items.filter(b => allowed.has(b.group)
      && (!quick.has('overdue') || b.overdueDays > 0)
      && (!quick.has('stale') || b.stale)
      && (!quick.has('deal') || !!b.task.dealId)
      && (!quick.has('important') || b.task.priority === 2)
      && (!quick.has('nodeadline') || (!b.task.deadline && b.col !== 'done'))
      && (!needle || b.task.title.toLowerCase().includes(needle) || String(b.task.id) === needle));
  }, [items, quick, q]);
  const countOf = (pred: (b: BoardItem) => boolean) => items.filter(pred).length;
  const backlogN = useMemo(() => filtered.filter(b => b.col === 'backlog').length, [filtered]);

  const chip = (k: QuickKey, label: string, icon: React.ReactNode, count: number | null, title?: string): QuickFilter =>
    ({ key: k, label, icon, count, active: quick.has(k), onToggle: () => toggleQuick(k), title });
  const quickChips: QuickFilter[] = [
    chip('mine', GROUP_LABEL.mine, <User size={15} aria-hidden />, countOf(b => b.group === 'mine' && b.col !== 'done'), 'Я исполнитель'),
    chip('delegated', GROUP_LABEL.delegated, <Send size={15} aria-hidden />, countOf(b => b.group === 'delegated' && b.col !== 'done'), 'Я постановщик, исполнитель — другой'),
    chip('help', GROUP_LABEL.help, <HandHelping size={15} aria-hidden />, countOf(b => b.group === 'help' && b.col !== 'done'), 'Я соисполнитель'),
    chip('watch', GROUP_LABEL.watch, <Eye size={15} aria-hidden />, countOf(b => b.group === 'watch'), 'Я наблюдатель — по умолчанию скрыто'),
    chip('overdue', 'Просрочено', <Flame size={15} aria-hidden />, countOf(b => b.overdueDays > 0 && b.col !== 'backlog')),
    chip('stale', 'Без движения', <Clock3 size={15} aria-hidden />, countOf(b => b.stale), 'Нет изменений и комментариев 3+ дня'),
    chip('deal', 'По сделкам', <Briefcase size={15} aria-hidden />, countOf(b => !!b.task.dealId && b.col !== 'done')),
    chip('important', 'Важные', <Star size={15} aria-hidden />, countOf(b => b.task.priority === 2 && b.col !== 'done')),
    chip('nodeadline', 'Без срока', <AlarmClock size={15} aria-hidden />, countOf(b => !b.task.deadline && b.col !== 'done' && b.col !== null)),
    chip('backlog', 'Завалы', <Archive size={15} aria-hidden />, countOf(b => b.col === 'backlog'), 'Старше 30 дней — амнистия. Показать колонку «Завалы»'),
  ];

  const tabs = (
    <PageTabs active={view} ariaLabel="Вид" items={[
      { key: 'day', label: 'День', onSelect: () => goView('day') },
      { key: 'board', label: 'Доска', onSelect: () => goView('board') },
      { key: 'list', label: 'Список', onSelect: () => goView('list') },
      ...(canDept ? [{ key: 'team', label: 'Команда', onSelect: () => goView('team') }] : []),
    ]} />
  );

  const onDragAttempt = (a: DragAttempt) => {
    if (!a.to || a.to === a.from) return;
    setDrag(a.to === 'done' || a.to === 'control'
      ? 'Закрыть задачу перетаскиванием можно будет в следующей версии — с коротким «что сделано». Пока — откройте задачу → «Открыть в Битриксе».'
      : 'Перенос срока перетаскиванием появится в следующей версии: с причиной и не больше 2 раз (дальше — через постановщика). Пока — откройте задачу → «Открыть в Битриксе».');
  };

  const d = board.data;
  const readOnly = !!d?.readOnly;
  return (
    <KanbanPage
      title="Мои задачи"
      updating={board.isFetching && !!d}
      fitBoard={view === 'board'}
      tabs={tabs}
      toolbar={view === 'board' && (hasBitrixId || person) ? {
        lead: <>
          <PageTabs active={layout} ariaLabel="Раскладка доски" items={[
            { key: 'deadline', label: 'По срокам', onSelect: () => setParams({ layout: null }) },
            { key: 'status', label: 'По статусам', onSelect: () => setParams({ layout: 'status' }) },
          ]} />
        </>,
        // Группировка — в «extra»: на телефоне уходит в свёрнутую панель «Фильтры», первый экран — карточки.
        extra: <SearchSelect options={GROUPING_OPTIONS} value={grouping} onChange={v => setParams({ group: v === 'role' ? null : v })} ariaLabel="Группировка в колонке" className="w-56 max-w-full" />,
        extraCount: grouping === 'role' ? 0 : 1,
        search: { value: q, onChange: v => setParams({ q: v || null }), onClear: () => setParams({ q: null }), placeholder: 'Название или № задачи' },
        quick: quickChips,
        guideHref: '/my/guide',
        reset: { visible: quick.size > 0 || !!q, onReset: () => setParams({ f: null, q: null }) },
      } : null}
      headerRight={view === 'board' ? null : (
        <Link href="/my/guide" className={BTN_IDLE} aria-label="Как работать?"><HelpCircle size={16} aria-hidden /> <span className="hidden sm:inline">Как работать?</span></Link>
      )}
      notices={<>
        {!hasBitrixId && !person && view !== 'team' && <NoBitrixId />}
        {readOnly && d && <PersonBanner name={d.person.name} onSelf={() => setParams({ person: null })} />}
        {needBoard && board.error && <KanbanNotice tone="error">{(board.error as Error).message}</KanbanNotice>}
        {needBoard && board.isLoading && <KanbanNotice>Собираю задачи…</KanbanNotice>}
        {needBoard && d && <SyncBanner sync={d.sync} notes={d.notes} />}
        {view === 'board' && !quick.has('backlog') && d && countOf(b => b.col === 'backlog') > 0 && (
          <p className="text-xs text-[var(--color-text-muted)]">
            Ещё {countOf(b => b.col === 'backlog')} в «Завалах» (старше 30 дней — амнистия, не горят).{' '}
            <button type="button" onClick={() => toggleQuick('backlog')} className="min-h-8 text-[var(--color-accent)] underline">Показать</button>
          </p>
        )}
        {view === 'board' && quick.has('backlog') && backlogN === 0 && d && <p className="text-xs text-[var(--color-text-muted)]">Завалов нет.</p>}
        {drag && (
          <div role="status" className="flex min-w-0 items-start gap-2 rounded-lg bg-[var(--color-accent-soft)] px-3 py-2 text-sm">
            <span className="min-w-0 flex-1">{drag}</span>
            <button type="button" onClick={() => setDrag(null)} aria-label="Закрыть подсказку" className="tap-target shrink-0 rounded p-1"><X size={14} /></button>
          </div>
        )}
      </>}
      overlays={taskId ? <MyTaskOverlay taskId={taskId} onClose={() => setParams({ task: null })} /> : null}
    >
      {view === 'board' && d && (
        <BoardView items={filtered} layout={layout} grouping={grouping} showBacklog={quick.has('backlog')} now={now}
          onOpen={id => setParams({ task: String(id) })} onDragAttempt={onDragAttempt} />
      )}
      {view === 'day' && d && (
        <DayView items={items} tiles={d.tiles} person={person} day={sp.get('day')} now={now}
          onDay={ymd => setParams({ day: ymd })} onOpen={id => setParams({ task: String(id) })} />
      )}
      {view === 'list' && (hasBitrixId || person) && (
        <div className="flex min-w-0 flex-col gap-3 px-4 pb-6 sm:px-6">
          <AllTab person={person} sp={sp} setParams={setParams} onOpen={id => setParams({ task: String(id) })} onSelf={() => setParams({ person: null })} />
        </div>
      )}
      {view === 'team' && (
        <div className="flex min-w-0 flex-col gap-3 px-4 pb-6 sm:px-6">
          <DeptTab onPerson={id => setParams({ view: 'board', person: id })} />
        </div>
      )}
    </KanbanPage>
  );
}

function NoBitrixId() {
  const { isBitrixIframe } = useAppMode();
  return (
    <p className="rounded-md bg-[var(--color-bg-hover)] px-3 py-2 text-[13px] text-[var(--color-text-muted)]">
      К вашему аккаунту не привязан сотрудник Битрикса — задачи не найти.
      {isBitrixIframe ? ' Обратитесь к администратору Монолитики.' : ' Откройте Монолитику один раз из Битрикса — аккаунт привяжется сам.'}
    </p>
  );
}

function PersonBanner({ name, onSelf }: { name: string; onSelf: () => void }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-md bg-[var(--color-accent-soft)] px-3 py-2 text-[13px]">
      <span className="min-w-0 flex-1">Задачи сотрудника <b className="font-medium">{name}</b> — только просмотр.</span>
      <button type="button" onClick={onSelf} className="min-h-11 rounded-md px-2 text-[var(--color-accent)] hover:underline sm:min-h-8">← Мои задачи</button>
    </div>
  );
}

// ── Список (бывшее «Все») ────────────────────────────────────────────────────────────────────────────────────────────────────────
const ROLE_OPTIONS = (Object.keys(ROLE_LABEL) as MyRole[]).map(k => ({ value: k, label: ROLE_LABEL[k] }));
const STATE_OPTIONS = [
  { value: 'open', label: 'Открытые' }, { value: 'waiting', label: 'Ждут контроля' },
  { value: 'closed', label: 'Закрытые' }, { value: 'all', label: 'Все, включая закрытые' },
];

function AllTab({ person, sp, setParams, onOpen, onSelf }: {
  person: string | null; sp: URLSearchParams; setParams: (p: Record<string, string | null>) => void; onOpen: (id: number) => void; onSelf: () => void;
}) {
  const qText = sp.get('q') ?? '';
  const [draft, setDraft] = useState(qText);
  const state = sp.get('state') ?? 'open';
  const roles = (sp.get('roles') ?? '').split(',').filter(Boolean);
  const groups = (sp.get('groups') ?? '').split(',').filter(Boolean);
  const overdue = sp.get('overdue') === '1';
  const qs = new URLSearchParams();
  if (person) qs.set('person', person);
  if (qText) qs.set('q', qText);
  qs.set('state', state);
  if (roles.length) qs.set('roles', roles.join(','));
  if (groups.length) qs.set('groups', groups.join(','));
  if (overdue) qs.set('overdue', '1');
  const q = useQuery<AllResponse>({
    queryKey: ['my-tasks', 'all', qs.toString()],
    queryFn: () => getJson(`/api/my-tasks/all?${qs.toString()}`),
    staleTime: 60_000, placeholderData: prev => prev,
  });
  const d = q.data;
  return (
    <>
      {d?.readOnly && <PersonBanner name={d.person.name} onSelf={onSelf} />}
      <form className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center"
        onSubmit={e => { e.preventDefault(); setParams({ q: draft.trim() || null }); }}>
        <label className="relative min-w-0 sm:w-64">
          <Search size={16} aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]" />
          <input value={draft} onChange={e => setDraft(e.target.value)} onBlur={() => draft.trim() !== qText && setParams({ q: draft.trim() || null })}
            placeholder="Название или № задачи" aria-label="Поиск задач" inputMode="search"
            className="min-h-11 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-bg-surface)] pl-8 pr-2 text-base sm:min-h-9 sm:text-sm" />
        </label>
        <SearchSelect options={STATE_OPTIONS} value={state} onChange={v => setParams({ state: v === 'open' ? null : v })} ariaLabel="Состояние" className="sm:w-52" />
        <SearchMultiSelect options={ROLE_OPTIONS} value={roles} onChange={v => setParams({ roles: v.join(',') || null })} allLabel="Все роли" unitLabel="роли" ariaLabel="Моя роль" className="sm:w-44" />
        <SearchMultiSelect options={(d?.groups ?? []).map(g => ({ value: String(g.id), label: g.name }))} value={groups}
          onChange={v => setParams({ groups: v.join(',') || null })} allLabel="Все проекты" unitLabel="проекта" ariaLabel="Проект" className="sm:w-52" />
        <label className="inline-flex min-h-11 items-center gap-2 text-[13px] sm:min-h-9">
          <input type="checkbox" checked={overdue} onChange={e => setParams({ overdue: e.target.checked ? '1' : null })} className="size-4" />
          только просроченные
        </label>
      </form>
      {d && <SyncBanner sync={d.sync} />}
      {q.isLoading && <p className="text-[var(--color-text-muted)]">Загружаю…</p>}
      {q.error && <p className="rounded-md bg-[var(--color-negative-soft)] px-3 py-2 text-[13px] text-[var(--color-negative)]">{(q.error as Error).message}</p>}
      {d && (
        <>
          <p className="text-[12px] text-[var(--color-text-muted)]">
            Найдено: {d.rows.length}{d.truncated ? ' (показаны первые 2000 — уточните поиск)' : ''}.
            {state === 'open' && !qText ? ' Закрытые — фильтром «Закрытые» или поиском.' : ''}
          </p>
          <ul className="flex min-w-0 flex-col gap-2">
            {d.rows.map(r => (
              <TaskRow key={r.task.id} task={r.task}
                reason={r.overdueDays > 0 ? `просрочено ${r.overdueDays} дн.` : STATUS_LABEL[r.task.status]}
                overdue={r.overdueDays > 0}
                roleText={r.roles.map(x => ROLE_LABEL[x]).join(', ')}
                onOpen={() => onOpen(r.task.id)} />
            ))}
          </ul>
        </>
      )}
    </>
  );
}

// ── Команда (бывший «Отдел») ──────────────────────────────────────────────────────────────────────────────────────────────────────
const LIGHT: Record<DeptRow['light'], { dot: string; label: string }> = {
  red: { dot: 'bg-[var(--color-negative)]', label: 'тонет' },
  yellow: { dot: 'bg-[var(--color-warning)]', label: 'есть просрочки' },
  green: { dot: 'bg-[var(--color-positive)]', label: 'в порядке' },
};

function DeptTab({ onPerson }: { onPerson: (id: string) => void }) {
  const q = useQuery<DeptResponse>({ queryKey: ['my-tasks', 'dept'], queryFn: () => getJson('/api/my-tasks/dept'), staleTime: 60_000 });
  if (q.isLoading) return <p className="text-[var(--color-text-muted)]">Собираю отдел…</p>;
  if (q.error) return <p className="rounded-md bg-[var(--color-negative-soft)] px-3 py-2 text-[13px] text-[var(--color-negative)]">{(q.error as Error).message}</p>;
  const d = q.data!;
  return (
    <>
      <SyncBanner sync={d.sync} notes={d.notes} />
      {!d.rows.length && <p className="text-[var(--color-text-muted)]">У сотрудников вашей зоны нет открытых задач.</p>}
      {/* Телефон — карточки, от 768px — таблица. */}
      <ul className="flex min-w-0 flex-col gap-2 md:hidden">
        {d.rows.map(r => (
          <li key={r.id} className="min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <span className={`size-3 shrink-0 rounded-full ${LIGHT[r.light].dot}`} title={LIGHT[r.light].label} aria-label={LIGHT[r.light].label} />
              <span className="min-w-0 flex-1 truncate font-medium">{r.name}</span>
              <button type="button" onClick={() => onPerson(r.id)} className="min-h-11 rounded-md px-3 text-[13px] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)]">Доска</button>
            </div>
            <div className="mt-1 flex flex-wrap gap-x-3 text-[12px] text-[var(--color-text-muted)]">
              {r.deptName && <span>{r.deptName}</span>}
              <span className={r.burning ? 'font-medium text-[var(--color-negative)]' : ''}>горит {r.burning}{r.oldestBurningDays ? ` (до ${r.oldestBurningDays} дн.)` : ''}</span>
              <span>открыто {r.open}</span>
              {r.backlog > 0 && <span>завалы {r.backlog}</span>}
              {r.toAccept > 0 && <span>принять {r.toAccept}</span>}
              {r.movesByExecutor30d > 0 && <span>переносов {r.movesByExecutor30d}</span>}
              <span>закрыто за неделю {r.closedWeek}</span>
            </div>
            <LoadBar n={r.todayTasks} className="mt-1.5" />
          </li>
        ))}
      </ul>
      {d.rows.length > 0 && (
        <div className="scroll-x hidden md:block">
          <table className="w-full min-w-[920px] text-[13px]">
            <thead className="text-left text-[12px] text-[var(--color-text-muted)]">
              <tr>
                <th className="py-2 pr-2 font-medium">Сотрудник</th>
                <th className="px-2 font-medium" title="Просрочено не больше 30 дней">Горит</th>
                <th className="px-2 font-medium" title="Самая старая горящая просрочка">Старейшая</th>
                <th className="px-2 font-medium">Открыто</th>
                <th className="px-2 font-medium" title="Просрочено больше 30 дней — амнистия">Завалы</th>
                <th className="px-2 font-medium" title="Сдал на контроль, ждёт постановщика">Сдал</th>
                <th className="px-2 font-medium" title="Ему на приёмку (он постановщик)">Принять</th>
                <th className="px-2 font-medium" title="Переносы срока исполнителем за 30 дней">Переносы</th>
                <th className="px-2 font-medium" title="Задачи на сегодня (срок сегодня и горящие) × 30 минут против 8 часов">Загрузка сегодня</th>
                <th className="px-2 font-medium" title="Закрыто исполнителем с понедельника">Закрыто за неделю</th>
                <th className="px-2" />
              </tr>
            </thead>
            <tbody>
              {d.rows.map(r => (
                <tr key={r.id} className="border-t border-[var(--color-border)]">
                  <td className="py-2 pr-2">
                    <div className="flex items-center gap-2">
                      <span className={`size-3 shrink-0 rounded-full ${LIGHT[r.light].dot}`} title={LIGHT[r.light].label} aria-label={LIGHT[r.light].label} />
                      <span className="min-w-0">
                        <span className="block font-medium">{r.name}</span>
                        {r.deptName && <span className="block text-[11.5px] text-[var(--color-text-muted)]">{r.deptName}</span>}
                      </span>
                    </div>
                  </td>
                  <td className={`px-2 tabular-nums ${r.burning ? 'font-semibold text-[var(--color-negative)]' : ''}`}>{r.burning}</td>
                  <td className="px-2 tabular-nums">{r.oldestBurningDays ? `${r.oldestBurningDays} дн.` : '—'}</td>
                  <td className="px-2 tabular-nums">{r.open}</td>
                  <td className="px-2 tabular-nums text-[var(--color-text-muted)]">{r.backlog || '—'}</td>
                  <td className="px-2 tabular-nums">{r.waitingControl || '—'}</td>
                  <td className="px-2 tabular-nums">{r.toAccept || '—'}</td>
                  <td className="px-2 tabular-nums">{r.movesByExecutor30d || '—'}</td>
                  <td className="px-2"><LoadBar n={r.todayTasks} className="w-32" /></td>
                  <td className="px-2 tabular-nums">{r.closedWeek || '—'}</td>
                  <td className="px-2 text-right">
                    <button type="button" onClick={() => onPerson(r.id)} className="min-h-11 whitespace-nowrap rounded-md px-2 text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)]">Доска →</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** Мини-полоса загрузки «Команды»: задачи на сегодня × 30 мин против 8 часов (встречи людей не считаем — дорого). */
function LoadBar({ n, className = '' }: { n: number; className?: string }) {
  const min = n * DEFAULT_EST_MIN;
  const pct = Math.round((min / WORK_DAY_MIN) * 100);
  const tone = pct > 100 ? 'bg-[var(--color-negative)]' : pct > 85 ? 'bg-[var(--color-warning)]' : 'bg-[var(--color-positive)]';
  return (
    <span className={`flex min-w-0 items-center gap-2 ${className}`} title={`${n} задач на сегодня ≈ ${Math.floor(min / 60)} ч ${min % 60} мин из 8 ч`}>
      <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--color-bg-hover)]"><span className={`block h-full ${tone}`} style={{ width: `${Math.min(100, pct)}%` }} /></span>
      <span className="shrink-0 text-[11.5px] tabular-nums text-[var(--color-text-muted)]">{pct}%</span>
    </span>
  );
}

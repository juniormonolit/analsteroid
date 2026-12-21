'use client';
// «Мои задачи» (/my, MY_TASKS_SPEC.md) — личная очередь внимания по всем задачам Битрикса.
// Вкладки (flex-wrap, без горизонтальной ленты — правило CLAUDE.md п.12): Фокус · Все · Отдел (руководителю).
// Всё состояние — в адресе: ?tab=focus|all|dept&person=<bitrixId>&task=<id>&q=&state=&roles=&groups=&overdue=1.
// person — чужой «Фокус»/«Все» на чтение (только в зоне руководителя, сервер проверяет).
import { useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, CircleHelp, Search } from 'lucide-react';
import { SearchSelect } from '@/components/ui/SearchSelect';
import { SearchMultiSelect } from '@/components/ui/SearchMultiSelect';
import { useAppMode } from '@/lib/hooks/useAppMode';
import type { AllResponse, DeptResponse, DeptRow, FocusResponse, FocusSection, MyRole } from '../engine/types';
import { MyTaskOverlay } from './MyTaskOverlay';
import { ROLE_LABEL, STATUS_LABEL, SyncBanner, TaskRow } from './shared';

type Tab = 'focus' | 'all' | 'dept';

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error ?? `Ошибка ${r.status}`);
  return j as T;
}

export function MyTasksPage({ canDept, hasBitrixId }: { canDept: boolean; hasBitrixId: boolean }) {
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const tabParam = sp.get('tab');
  const tab: Tab = tabParam === 'all' ? 'all' : tabParam === 'dept' && canDept ? 'dept' : 'focus';
  const person = sp.get('person');
  const taskId = Number(sp.get('task')) || null;

  const setParams = (patch: Record<string, string | null>) => {
    const p = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(patch)) { if (v == null || v === '') p.delete(k); else p.set(k, v); }
    const s = p.toString();
    router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false });
  };

  const tabs: { key: Tab; label: string }[] = [
    { key: 'focus', label: 'Фокус' }, { key: 'all', label: 'Все' }, ...(canDept ? [{ key: 'dept' as const, label: 'Отдел' }] : []),
  ];

  return (
    <div className="h-full overflow-y-auto overflow-x-hidden">
      <div className="mx-auto flex w-full max-w-4xl min-w-0 flex-col gap-3 px-4 py-4 sm:px-6">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h1 className="min-w-0 flex-1 text-xl font-semibold">Мои задачи</h1>
          <Link href="/my/guide" className="inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-[13px] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)] sm:min-h-9">
            <CircleHelp size={16} aria-hidden /> Как работать?
          </Link>
        </div>
        <div className="flex flex-wrap gap-1 border-b border-[var(--color-border)]" role="tablist">
          {tabs.map(t => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key}
              onClick={() => setParams({ tab: t.key === 'focus' ? null : t.key, ...(t.key === 'dept' ? { person: null } : {}) })}
              className={`-mb-px min-h-11 border-b-2 px-3 py-2 text-sm font-medium ${tab === t.key
                ? 'border-[var(--color-accent)] text-[var(--color-accent)]'
                : 'border-transparent text-[var(--color-text-muted)] hover:text-[var(--color-text)]'}`}>
              {t.label}
            </button>
          ))}
        </div>
        {!hasBitrixId && !person && tab !== 'dept' && <NoBitrixId />}
        {tab === 'focus' && (hasBitrixId || person) && <FocusTab person={person} onOpen={id => setParams({ task: String(id) })} onSelf={() => setParams({ person: null })} />}
        {tab === 'all' && (hasBitrixId || person) && <AllTab person={person} sp={sp} setParams={setParams} onOpen={id => setParams({ task: String(id) })} onSelf={() => setParams({ person: null })} />}
        {tab === 'dept' && <DeptTab onPerson={id => setParams({ tab: null, person: id })} />}
      </div>
      {taskId && <MyTaskOverlay taskId={taskId} onClose={() => setParams({ task: null })} />}
    </div>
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

// ── Фокус ──────────────────────────────────────────────────────────────────────────────────────────────────────
function FocusTab({ person, onOpen, onSelf }: { person: string | null; onOpen: (id: number) => void; onSelf: () => void }) {
  const q = useQuery<FocusResponse>({
    queryKey: ['my-tasks', 'focus', person ?? 'me'],
    queryFn: () => getJson(`/api/my-tasks/focus${person ? `?person=${encodeURIComponent(person)}` : ''}`),
    staleTime: 60_000, refetchInterval: 3 * 60_000,
  });
  if (q.isLoading) return <p className="text-[var(--color-text-muted)]">Собираю задачи…</p>;
  if (q.error) return <p className="rounded-md bg-[var(--color-negative-soft)] px-3 py-2 text-[13px] text-[var(--color-negative)]">{(q.error as Error).message}</p>;
  const d = q.data!;
  const empty = d.sections.every(s => !s.items.length);
  return (
    <>
      {d.readOnly && <PersonBanner name={d.person.name} onSelf={onSelf} />}
      <SyncBanner sync={d.sync} notes={d.notes} />
      {empty && <p className="rounded-md bg-[var(--color-bg-hover)] px-3 py-6 text-center text-[14px] text-[var(--color-text-muted)]">Открытых задач нет — всё чисто.</p>}
      {d.sections.filter(s => s.items.length).map(s => <FocusBlock key={s.key} s={s} onOpen={onOpen} />)}
    </>
  );
}

const NEED: Record<string, string> = {
  'Принять': 'принять задачу в работу', 'Сделал': 'сделать и сдать', 'Принять работу': 'проверить и принять работу', 'Ответить': 'ответить в чате',
};

const SECTION_TONE: Record<FocusSection['key'], string> = {
  burning: 'text-[var(--color-negative)]', today: 'text-[var(--color-accent)]', waiting: 'text-[var(--color-warning)]',
  delegated: 'text-[var(--color-text)]', later: 'text-[var(--color-text-muted)]', backlog: 'text-[var(--color-text-muted)]',
};

function FocusBlock({ s, onOpen }: { s: FocusSection; onOpen: (id: number) => void }) {
  const [open, setOpen] = useState(!s.collapsed);
  const [all, setAll] = useState(false);
  const shown = s.visible != null && !all ? s.items.slice(0, s.visible) : s.items;
  const rest = s.items.length - shown.length;
  return (
    <section className="min-w-0">
      <button type="button" onClick={() => setOpen(v => !v)} aria-expanded={open}
        className={`flex min-h-11 w-full items-center gap-1.5 text-left text-[15px] font-semibold ${SECTION_TONE[s.key]}`}>
        {open ? <ChevronDown size={18} aria-hidden /> : <ChevronRight size={18} aria-hidden />}
        <span className="min-w-0 flex-1">{s.title}</span>
        <span className="rounded-full bg-[var(--color-bg-hover)] px-2 text-[12px] font-medium text-[var(--color-text-secondary)]">{s.items.length}</span>
      </button>
      {open && (
        <>
          {s.key === 'backlog' && (
            <p className="mb-2 text-[12px] text-[var(--color-text-muted)]">Амнистия: старые просрочки не горят и никуда не эскалируются. Разберите их за неделю — закройте или поставьте реальный срок в Битриксе.</p>
          )}
          <ul className="flex min-w-0 flex-col gap-2">
            {shown.map(it => (
              <TaskRow key={it.task.id} task={it.task} reason={it.reason} overdue={it.overdueDays > 0}
                roleText={it.role === 'responsible' ? null : ROLE_LABEL[it.role]}
                need={NEED[it.action] ?? null}
                onOpen={() => onOpen(it.task.id)}
                extra={s.key === 'delegated' && it.task.responsibleName ? <span>исполнитель: {it.task.responsibleName}</span> : null} />
            ))}
          </ul>
          {rest > 0 && (
            <button type="button" onClick={() => setAll(true)} className="mt-2 min-h-11 rounded-md px-2 text-[13px] text-[var(--color-accent)] hover:underline sm:min-h-8">
              ещё {rest}
            </button>
          )}
        </>
      )}
    </section>
  );
}

// ── Все ────────────────────────────────────────────────────────────────────────────────────────────────────────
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

// ── Отдел ──────────────────────────────────────────────────────────────────────────────────────────────────────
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
              <button type="button" onClick={() => onPerson(r.id)} className="min-h-11 rounded-md px-3 text-[13px] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)]">Фокус</button>
            </div>
            <div className="mt-1 flex flex-wrap gap-x-3 text-[12px] text-[var(--color-text-muted)]">
              {r.deptName && <span>{r.deptName}</span>}
              <span className={r.burning ? 'font-medium text-[var(--color-negative)]' : ''}>горит {r.burning}{r.oldestBurningDays ? ` (до ${r.oldestBurningDays} дн.)` : ''}</span>
              <span>открыто {r.open}</span>
              {r.backlog > 0 && <span>завалы {r.backlog}</span>}
              {r.toAccept > 0 && <span>принять {r.toAccept}</span>}
              {r.movesByExecutor30d > 0 && <span>переносов {r.movesByExecutor30d}</span>}
            </div>
          </li>
        ))}
      </ul>
      {d.rows.length > 0 && (
        <div className="scroll-x hidden md:block">
          <table className="w-full min-w-[720px] text-[13px]">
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
                  <td className="px-2 text-right">
                    <button type="button" onClick={() => onPerson(r.id)} className="min-h-11 whitespace-nowrap rounded-md px-2 text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)]">Фокус →</button>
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

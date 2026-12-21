'use client';
// «Мои задачи» 2.0 — вид «Доска» (концепция, раздел 3; итерация 1 — только чтение). Колонки «по срокам» или «по статусам»
// на общем KanbanBoard, карточка — общий KanbanCard. Внутри колонки — группы по моей роли (renderItems): «Делаю я»
// раскрыта, «Я поставил» / «Помогаю» / «Наблюдаю» свёрнуты — «Горит» не шумит чужими задачами (правка владельца 21.12).
// Перетаскивание пока объясняет себя (onDragAttempt): перенос срока с причиной и лимитом — итерация 2.
import { useMemo, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { KanbanBoard, type DragAttempt, type KanbanColumn } from '@/components/kanban/KanbanBoard';
import { KanbanCard, type CardSignal } from '@/components/kanban/KanbanCard';
import type { BoardItem, DeadlineCol, RoleGroup, StatusCol } from '../engine/board';
import { DEADLINE_COLS, ROLE_GROUPS, STATUS_COLS, relDeadline } from '../engine/board';
import { fmtDT } from './shared';

export type BoardLayout = 'deadline' | 'status';
export type BoardGrouping = 'role' | 'project' | 'creator' | 'none';

const DEADLINE_META: Record<DeadlineCol, { title: string; color: string; hint: string | null; empty: string }> = {
  backlog: { title: 'Завалы', color: 'var(--color-text-muted)', hint: 'старше 30 дней — амнистия', empty: 'Завалов нет' },
  burning: { title: 'Горит', color: 'var(--color-negative)', hint: 'срок прошёл, до 30 дней', empty: 'Ничего не горит' },
  today: { title: 'Сегодня', color: 'var(--color-accent)', hint: null, empty: 'На сегодня ничего' },
  tomorrow: { title: 'Завтра', color: '#3c78d8', hint: null, empty: 'На завтра ничего' },
  week: { title: 'Эта неделя', color: '#6d9eeb', hint: 'до воскресенья', empty: 'На неделю ничего' },
  later: { title: 'Позже', color: 'var(--color-text-muted)', hint: 'позже, без срока, отложенные', empty: 'Пусто' },
  waiting: { title: 'Ждут меня', color: 'var(--color-warning)', hint: 'приёмка и непринятые новые', empty: 'Никто не ждёт' },
  control: { title: 'Сдано', color: '#8e7cc3', hint: 'ждёт постановщика', empty: 'Ничего не ждёт приёмки' },
  done: { title: 'Сделано за 7 дней', color: 'var(--color-positive)', hint: null, empty: 'Пока ничего' },
};
const STATUS_META: Record<StatusCol, { title: string; color: string; hint: string }> = {
  new: { title: 'Новые', color: 'var(--color-accent)', hint: 'Ещё не приняты в работу' },
  progress: { title: 'В работе', color: '#3c78d8', hint: 'Ждёт выполнения и выполняется' },
  control: { title: 'Ждёт контроля', color: '#8e7cc3', hint: 'Сдано постановщику на приёмку' },
  deferred: { title: 'Отложены', color: 'var(--color-text-muted)', hint: 'Отложенные в Битриксе' },
  done: { title: 'Выполнено (7 дней)', color: 'var(--color-positive)', hint: 'Закрыто за последние 7 дней' },
};

export const GROUP_LABEL: Record<RoleGroup, string> = { mine: 'Делаю я', delegated: 'Я поставил', help: 'Помогаю', watch: 'Наблюдаю' };
const ROLE_BADGE: Record<RoleGroup, string> = { mine: 'Исп.', delegated: 'Пост.', help: 'Соисп.', watch: 'Набл.' };

const money = (n: number | null) => (n && n > 0 ? `${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 }).format(n >= 1e6 ? Math.round(n / 1e5) / 10 : Math.round(n / 1000))}${n >= 1e6 ? ' млн' : ' тыс.'}` : null);

function signalOf(b: BoardItem): CardSignal {
  if (b.overdueDays > 0 && b.group === 'mine') return 'negative';
  if (b.col === 'waiting') return 'accent';
  if (b.stale && b.group !== 'watch') return 'warning';
  return null;
}

function MyCard({ b, now, onOpen }: { b: BoardItem; now: number; onOpen: (id: number) => void }) {
  const t = b.task;
  const rel = (b.col === 'done' || b.statusCol === 'done') && t.closedAt ? `закрыта ${fmtDT(t.closedAt)}` : relDeadline(t.deadline, now);
  const who = b.group === 'mine' || b.group === 'help' ? (t.creatorName && t.creatorId !== t.responsibleId ? `от ${short(t.creatorName)}` : null)
    : t.responsibleName ? `кому: ${short(t.responsibleName)}` : null;
  return (
    <KanbanCard id={t.id} onOpen={() => onOpen(t.id)} title={t.title} titleAttr={t.title}
      badge={<span className="shrink-0 rounded bg-[var(--color-bg-hover)] px-1 py-0.5 text-[10.5px] font-medium text-[var(--color-text-secondary)]" title={b.roles.join(', ')}>{ROLE_BADGE[b.group]}</span>}
      amount={money(t.dealAmount)} amountTitle={t.dealAmount ? `Сумма сделки: ${t.dealAmount.toLocaleString('ru-RU')} ₽` : undefined}
      signal={signalOf(b)}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-[var(--color-text-muted)]">
        {rel && <span className={b.overdueDays > 0 ? 'font-medium text-[var(--color-negative)]' : 'text-[var(--color-text-secondary)]'}>{rel}</span>}
        {who && <span className="min-w-0 truncate">{who}</span>}
        {t.groupName && <span className="min-w-0 truncate">{t.groupName}</span>}
      </div>
      {(b.reason && b.col !== 'done' && !/^просрочено/.test(b.reason)) || t.deadlineMovesByExecutor > 0 || t.priority === 2 || t.dealId || b.stale ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1 text-[11px]">
          {t.priority === 2 && <span className="rounded bg-[var(--color-negative-soft)] px-1.5 py-0.5 text-[var(--color-negative)]">важная</span>}
          {t.deadlineMovesByExecutor > 0 && (
            <span className={`rounded px-1.5 py-0.5 ${t.deadlineMovesByExecutor >= 2 ? 'bg-[var(--color-warning)]/15 text-[var(--color-warning)]' : 'bg-[var(--color-bg-hover)] text-[var(--color-text-secondary)]'}`}
              title="Сколько раз исполнитель сам переносил срок. Правило: не больше 2, дальше — через постановщика">перенос {Math.min(t.deadlineMovesByExecutor, 9)}/2</span>
          )}
          {t.dealId && <span className="rounded bg-[var(--color-bg-hover)] px-1.5 py-0.5 text-[var(--color-text-secondary)]">сделка {t.dealId}</span>}
          {b.stale && b.col !== 'done' && <span className="rounded bg-[var(--color-warning)]/15 px-1.5 py-0.5 text-[var(--color-warning)]">без движения</span>}
          {b.reason && b.col !== 'done' && !/^просрочено/.test(b.reason) && b.col !== 'control' && <span className="text-[var(--color-text-muted)]">{b.reason}</span>}
        </div>
      ) : null}
    </KanbanCard>
  );
}

const short = (name: string) => {
  const p = name.trim().split(/\s+/);
  return p.length >= 2 ? `${p[0]} ${p[1][0]}.` : name;
};

interface Group { key: string; label: string; items: BoardItem[]; defaultOpen: boolean }

function groupsOf(items: BoardItem[], by: BoardGrouping): Group[] {
  if (by === 'none') return [{ key: 'all', label: '', items, defaultOpen: true }];
  if (by === 'role') {
    const present = ROLE_GROUPS.filter(g => items.some(b => b.group === g));
    if (present.length <= 1) return [{ key: present[0] ?? 'all', label: '', items, defaultOpen: true }];
    // «Делаю я» раскрыта; если её нет — раскрыта первая из остальных.
    return present.map((g, i) => ({ key: g, label: GROUP_LABEL[g], items: items.filter(b => b.group === g), defaultOpen: g === 'mine' || (i === 0 && !present.includes('mine')) }));
  }
  const keyOf = (b: BoardItem) => (by === 'project' ? b.task.groupName ?? 'Без проекта' : b.task.creatorName ?? 'Постановщик не указан');
  const m = new Map<string, BoardItem[]>();
  for (const b of items) { const k = keyOf(b); m.set(k, [...(m.get(k) ?? []), b]); }
  const list = [...m].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'ru'));
  if (list.length <= 1) return [{ key: 'all', label: '', items, defaultOpen: true }];
  return list.map(([k, v]) => ({ key: k, label: k, items: v, defaultOpen: true }));
}

export function BoardView({ items, layout, grouping, showBacklog, now, onOpen, onDragAttempt }: {
  items: BoardItem[];
  layout: BoardLayout;
  grouping: BoardGrouping;
  showBacklog: boolean;
  now: number;
  onOpen: (id: number) => void;
  onDragAttempt: (a: DragAttempt) => void;
}) {
  // Свёрнутые/раскрытые группы — переопределения дефолта, ключ «раскладка|колонка|группа».
  const [toggled, setToggled] = useState<Set<string>>(new Set());
  const toggle = (k: string) => setToggled(s => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  const columns = useMemo<KanbanColumn<BoardItem>[]>(() => {
    if (layout === 'status') {
      return STATUS_COLS.map(k => ({ key: k, ...STATUS_META[k], items: items.filter(b => b.statusCol === k), emptyText: 'Пусто' }));
    }
    const keys: DeadlineCol[] = showBacklog ? ['backlog', ...DEADLINE_COLS] : DEADLINE_COLS;
    return keys.map(k => {
      const list = items.filter(b => b.col === k);
      const mine = list.filter(b => b.group === 'mine').length;
      const m = DEADLINE_META[k];
      return {
        key: k, title: m.title, hint: m.hint, color: m.color, items: list, emptyText: m.empty,
        // В «Горит» и сроках — счёт по своим, остальное подписью: чужое не раздувает «Горит».
        count: k === 'burning' || k === 'today' ? mine : list.length,
        headerSub: (k === 'burning' || k === 'today') && list.length > mine
          ? <span className="text-[11px] text-[var(--color-text-muted)]">+ {list.length - mine} не мои (свёрнуты)</span> : undefined,
      };
    });
  }, [items, layout, showBacklog]);

  return (
    <KanbanBoard<BoardItem, number>
      columns={columns}
      itemKey={b => b.task.id}
      width="fluid"
      ariaLabel="Колонка доски"
      phoneDefault={columns.find(c => c.key === 'burning' && c.items.some(b => b.group === 'mine'))?.key ?? columns.find(c => c.key === 'today' && c.items.length)?.key ?? null}
      onDragAttempt={onDragAttempt}
      renderCard={b => <MyCard b={b} now={now} onOpen={onOpen} />}
      renderItems={(col, list, renderOne) => groupsOf(list, grouping).map(g => {
        const key = `${layout}|${col.key}|${g.key}`;
        const open = toggled.has(key) ? !g.defaultOpen : g.defaultOpen;
        return (
          <div key={g.key} className="flex min-w-0 flex-col gap-2">
            {g.label && (
              <button type="button" onClick={() => toggle(key)} aria-expanded={open}
                className="flex min-h-9 min-w-0 items-center gap-1.5 rounded-md px-1 text-left text-xs font-semibold text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">
                <ChevronDown size={14} className={`shrink-0 transition-transform ${open ? '' : '-rotate-90'}`} aria-hidden />
                <span className="min-w-0 break-words">{g.label}</span>
                <span className="shrink-0 tabular-nums text-[var(--color-text-muted)]">· {g.items.length}</span>
              </button>
            )}
            {open && (
              <div className="grid min-w-0 gap-2 [grid-template-columns:repeat(auto-fill,minmax(min(100%,260px),1fr))]">
                {g.items.map(renderOne)}
              </div>
            )}
          </div>
        );
      })}
    />
  );
}

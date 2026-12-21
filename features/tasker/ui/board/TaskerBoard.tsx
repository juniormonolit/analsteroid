'use client';
// Доска Задачника на общем канбане (ТЗ 08.12 «единый канбан», этап 2): components/kanban/KanbanBoard — колонки, телефон
// «одна колонка + чипы», затухание ленты, перетаскивание, «Выбрать», свои колонки. Здесь — только конфиг сущности:
// какие колонки, куда можно тащить, как группировать карточки.
// Колонки: Новая · В работе · Завершена · На замере · Вырос · Не вырос (правки собрания 23.11: «Ждёт контроля» и
// «На доработку» — только когда в них есть задачи; «Итог» разделён по знаку результата).
// Перетаскивание (только мышью) — moveTargets(): между «Новая»/«В работе»; из «Завершена»/«На замере» обратно в «В работе»,
// пока нет вердикта (откат ошибочного завершения). Бросок в «Завершена» открывает карточку: завершение требует «Что сделано».
// На телефоне статус меняется кнопками в окне задачи.
// layout='days' (собрание 30.11, п.1) — доска исполнителя «Новые / На сегодня / На завтра / Выполнено»: колонки по дню
// слота/срока, задачи переходят сами; перетащить можно только в «Выполнено» (открывает карточку — закрытие с отчётом).
// Суммы в шапках — по задачам по сделке (сделка «сейчас», иначе при постановке).
import { useEffect, useMemo, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { KanbanBoard, type KanbanColumn } from '@/components/kanban/KanbanBoard';
import type { MenuItem } from '@/components/kanban/ColumnHeader';
import type { SelectApi } from '@/components/kanban/useSelection';
import { moneyShort } from '@/features/big-deals-kanban/ui/format';
import { TASKER_DONE_DAYS, type TaskerTask } from '../../types';
import {
  BOARD_COLUMNS, BOARD_COLUMN_LABELS, DAY_COLOR, DAY_COLUMNS, DAY_COLUMN_LABELS, OPTIONAL_COLUMNS, STATUS_COLOR, boardColumn, dayColumn, dayOrder,
  executorOf, moveTargets, shortName, type BoardColumn, type DayColumn, type MoveTarget,
} from '../shared/format';
import { TaskCard, taskAmount } from '../shared/TaskCard';

export type BoardLayout = 'days' | 'status';
type Col = BoardColumn | DayColumn;

const DAY_HINT: Record<DayColumn, string> = {
  d_new: 'Поставлено, работа не на сегодня и не на завтра',
  d_today: 'Работа сегодня; наверху — просроченные',
  d_tomorrow: 'Работа завтра',
  d_rework: 'РОП вернул на доработку — доделать и сдать заново',
  d_review: 'Исполнитель сдал задачу — постановщик (или РОП, директор) проверяет: «Принять работу» → «Выполнено», «На доработку» → обратно. Где принимать вам — кнопки на карточке',
  d_done: 'Закрыто с отчётом (задачи с контролем — принятые) — дальше автозамер',
};

const HINT: Record<BoardColumn, string> = {
  new: 'Поставлена, ещё не начата',
  in_progress: 'РОП или тренер работает с менеджером',
  rework: 'РОП вернул на доработку — доделать и сдать заново',
  review: 'Исполнитель сдал задачу — постановщик (или РОП, директор) проверяет: «Принять работу» → «Завершена», «На доработку» → обратно. Где принимать вам — кнопки на карточке',
  done: 'Закрыта с результатом «Что сделано»',
  measuring: 'Ждёт контрольной даты — потом автозамер',
  grown: 'Автозамер: показатель вырос',
  not_grown: 'Автозамер: без роста или мало данных',
};

/** Сумма задач по сделке колонки — для шапки (пусто — не показываем). */
export function columnSum(list: TaskerTask[]): string | null {
  const s = list.reduce((acc, t) => acc + (taskAmount(t) ?? 0), 0);
  return s > 0 ? moneyShort(s) : null;
}

/**
 * Группы колонки по исполнителю — в ЛЮБОЙ колонке от GROUP_FROM карточек, даже если исполнитель один (собрание 10.12, п.3:
 * «Ведут сами менеджеры · N» сворачивалась только в «Выполнено», где карточек много, а в «Ждёт контроля» — нет).
 * Одна карточка — без заголовка: сворачивать нечего.
 */
const GROUP_FROM = 2;
function groupsOf(list: TaskerTask[]): { key: string; label: string | null; tasks: TaskerTask[] }[] {
  if (list.length < GROUP_FROM) return [{ key: 'all', label: null, tasks: list }];
  const m = new Map<string, { label: string; tasks: TaskerTask[] }>();
  for (const t of list) {
    const ex = executorOf(t);
    const key = ex ? `${ex.role === 'менеджер' ? 'self' : ex.person.id}` : 'none';
    const label = !ex ? 'Без исполнителя' : ex.role === 'менеджер' ? 'Ведут сами менеджеры' : `${ex.role ? `${ex.role} ` : ''}${shortName(ex.person.name)}`;
    if (!m.has(key)) m.set(key, { label, tasks: [] });
    m.get(key)!.tasks.push(t);
  }
  return [...m.entries()].map(([key, g]) => ({ key, ...g })).sort((a, b) => b.tasks.length - a.tasks.length || a.label.localeCompare(b.label, 'ru'));
}

/** Свёрнутые группы — запоминаем в браузере (localStorage может быть недоступен: приватный режим, iframe Битрикса). */
const COLLAPSED_KEY = 'tasker:board:collapsed:v1';
function readCollapsed(): Set<string> {
  try {
    const v = JSON.parse(window.localStorage.getItem(COLLAPSED_KEY) ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 200) : []);
  } catch { return new Set(); }
}
function writeCollapsed(s: Set<string>) {
  try { window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...s].slice(0, 200))); } catch { /* не запомним — не страшно */ }
}

/** «Выполнено за …» (отзыв Попова 21.12): после общей «Очистить «Выполнено»» колонка говорит, что закрытое раньше скрыто,
 *  и даёт посмотреть закрытые за 7 / 30 / 90 дней (?done=, отсечка тогда не действует). */
export interface DoneWindow { clearedAt: string | null; days: string; onDays: (d: string) => void }

function fmtDayMonth(iso: string): string {
  return new Date(iso).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', timeZone: 'Europe/Moscow' });
}

function DoneWindowBar({ w }: { w: DoneWindow }) {
  const chip = (key: string, label: string) => (
    <button key={key} type="button" aria-pressed={w.days === key} onClick={() => w.onDays(key)}
      className={`tap-target rounded-md px-1.5 py-0.5 ${w.days === key ? 'bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]'}`}>
      {label}
    </button>
  );
  return (
    <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5 text-xs text-[var(--color-text-secondary)]">
      <span className="min-w-0">
        {w.days ? `Закрытые за ${w.days} дн.` : `Закрытое до очистки ${fmtDayMonth(w.clearedAt!)} скрыто.`}
      </span>
      <span className="min-w-0">{w.days ? 'Показать:' : 'Показать за:'}</span>
      {TASKER_DONE_DAYS.map(n => chip(String(n), `${n} дн.`))}
      {w.days && chip('', w.clearedAt !== null ? 'после очистки' : 'как обычно')}
    </div>
  );
}

export function TaskerBoard({ tasks, dragEnabled, onOpen, onMove, layout = 'status', select = null, menuFor, custom, done = null, onReview }: {
  tasks: TaskerTask[];
  dragEnabled: boolean;
  onOpen: (t: TaskerTask) => void;
  onMove: (t: TaskerTask, s: MoveTarget) => void;
  layout?: BoardLayout;
  select?: SelectApi<TaskerTask> | null;
  /** Меню «⋯» карточки. */
  menuFor?: (t: TaskerTask) => MenuItem[];
  /** Свои колонки: уже посчитанные колонки + «добавить». */
  custom?: { columns: KanbanColumn<TaskerTask>[]; onAdd: () => void; addDisabled: boolean } | null;
  /** Переключатель «Выполнено за …» — показывается, когда была очистка или выбран период. */
  done?: DoneWindow | null;
  /** «Принять работу» / «На доработку» прямо с карточки (отзыв Попова 21.12). */
  onReview?: (t: TaskerTask, action: 'accept' | 'return') => void;
}) {
  const days = layout === 'days';
  const colOf = (t: TaskerTask): Col => (days ? dayColumn(t) : boardColumn(t));
  const columns = useMemo<KanbanColumn<TaskerTask>[]>(() => {
    const all: Col[] = days ? DAY_COLUMNS : BOARD_COLUMNS;
    const by = new Map<Col, TaskerTask[]>(all.map(c => [c, []]));
    for (const t of tasks) by.get(days ? dayColumn(t) : boardColumn(t))?.push(t);
    for (const [c, list] of by) {
      if (!days) list.sort((a, b) => a.deadline.localeCompare(b.deadline));
      else if (c === 'd_done') list.sort((a, b) => Number(!!b.noReport) - Number(!!a.noReport) || (b.closedAt ?? b.deadline).localeCompare(a.closedAt ?? a.deadline));
      else list.sort(dayOrder);
    }
    // «Ждёт контроля» / «На доработку» — только когда в них есть задачи (у большинства задач Задачника их нет).
    return all.filter(c => !OPTIONAL_COLUMNS.has(c) || (by.get(c)?.length ?? 0) > 0).map(c => {
      const list = by.get(c) ?? [];
      const hint = days ? DAY_HINT[c as DayColumn] : HINT[c as BoardColumn];
      const doneBar = (c === 'd_done' || c === 'done') && done && (done.days || done.clearedAt) ? <DoneWindowBar w={done} /> : null;
      return {
        headerSub: doneBar,
        keepWide: !!doneBar,
        key: c,
        title: days ? DAY_COLUMN_LABELS[c as DayColumn] : BOARD_COLUMN_LABELS[c as BoardColumn],
        hint,
        color: days ? DAY_COLOR[c as DayColumn] : STATUS_COLOR[c as BoardColumn],
        items: list,
        sum: columnSum(list),
        emptyText: `Здесь пока ничего — ${hint.toLowerCase()}.`,
      };
    });
  }, [tasks, days, done]);

  // Читаем после монтирования (на сервере localStorage нет — иначе расхождение гидрации).
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  useEffect(() => { setCollapsed(readCollapsed()); }, []);
  const toggleGroup = (k: string) => setCollapsed(prev => {
    const n = new Set(prev); if (n.has(k)) n.delete(k); else n.add(k);
    writeCollapsed(n);
    return n;
  });

  return (
    <KanbanBoard<TaskerTask>
      columns={columns}
      custom={custom ? { columns: custom.columns, onAdd: custom.onAdd, addDisabled: custom.addDisabled, addHint: 'Своя колонка: задачи по вашим условиям' } : null}
      itemKey={t => t.id}
      ariaLabel="Статус"
      phoneDefault={days ? 'd_today' : null}
      select={select}
      dnd={{
        enabled: dragEnabled,
        canDrag: t => (days ? colOf(t) !== 'd_done' && moveTargets(t).includes('done') : moveTargets(t).length > 0),
        canDrop: (t, _from, to) => (days ? to === 'd_done' && colOf(t) !== 'd_done' && moveTargets(t).includes('done') : (moveTargets(t) as string[]).includes(to)),
        onDrop: (t, to) => { if (to === 'done' || to === 'd_done') onOpen(t); else onMove(t, to as MoveTarget); },
      }}
      renderCard={(t, ctx) => (
        <TaskCard task={t} onOpen={onOpen} draggable={ctx.draggable} dragging={ctx.dragging}
          onDragStart={ctx.onDragStart} onDragEnd={ctx.onDragEnd} selected={ctx.selected} onSelect={ctx.onSelect}
          menu={menuFor?.(t)} onReview={select ? undefined : onReview} />
      )}
      // Много карточек — подгруппы по исполнителю (сворачиваются); широкая колонка — карточки в 2+ столбца.
      renderItems={(col, items, renderOne) => groupsOf(items).map(g => {
        // Ключ — вид доски + колонка + группа: «свернул своих в „Ждёт контроля“» переживает перезагрузку.
        const key = `${layout}|${col.key}|${g.key}`;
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
                {g.tasks.map(renderOne)}
              </div>
            )}
          </div>
        );
      })} />
  );
}

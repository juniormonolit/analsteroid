'use client';
// «Сегодня» колонками (владелец 18.11: вертикальные секции не понравились — «как в повторке»): секция = колонка на всю
// высоту, карточки листаются внутри, доска — горизонтально. Стандартные слева в порядке сервера, «Свои колонки» —
// отдельной группой справа с плиткой «+ Своя колонка». С 08.12 — на общей доске components/kanban/KanbanBoard (этап 4).
import type { SelectApi as SelectApiOf } from '@/components/kanban/useSelection';
import { ColumnHeader as ColumnHeaderBase, SelectAllButton as SelectAllBase, type MenuItem } from '@/components/kanban/ColumnHeader';
import type { BigTaskCard, BigTodaySection } from '../engine/types';
import { BigTaskCardView } from './BigTaskCardView';
import { MAX_CUSTOM_COLUMNS } from './CustomColumnModal';
import { KanbanBoard, type KanbanColumn } from '@/components/kanban/KanbanBoard';
import { describeFilters } from './filters';
import { moneyShort } from './format';

const rub = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });

/** Выбор галочками — общий хук components/kanban/useSelection (ТЗ 08.12, этап 1). */
export type SelectApi = SelectApiOf<BigTaskCard>;
export type { MenuItem } from '@/components/kanban/ColumnHeader';
export { ColumnMenu } from '@/components/kanban/ColumnHeader';

/** «Выбрать показанные · N» — общая (components/kanban/ColumnHeader, ТЗ 08.12, этап 2). */
export function SelectAllButton({ cards, select }: { cards: BigTaskCard[]; select: SelectApi }) {
  return <SelectAllBase items={cards} select={select} keyOf={selKey} />;
}
const selKey = (c: BigTaskCard) => c.id;

/** Шапка колонки — общая (components/kanban/ColumnHeader); здесь — прежний API больших (total, sum числом). */
export function ColumnHeader({ title, hint, total, sum, color, custom, menu, children }: {
  title: string; hint?: string | null; total: number; sum: number; color: string; custom?: boolean; menu: MenuItem[]; children?: React.ReactNode;
}) {
  return <ColumnHeaderBase title={title} hint={hint} count={total} sum={sum > 0 ? moneyShort(sum) : null} color={color} custom={custom} menu={menu}>{children}</ColumnHeaderBase>;
}

const TONE: Record<string, string> = {
  control: '#e69138', almost_sold: '#0070bf', new: '#00c4fb', stuck: 'var(--color-negative)',
  lost_check: '#ff5752', related_answered: '#6aa84f',
};

export function TodayColumns({ sections, groups, onOpen, select, custom, menuFor, cardMenu }: {
  sections: BigTodaySection[];
  groups: { id: number; short: string }[];
  onOpen: (c: BigTaskCard) => void;
  select: SelectApi | null;
  /** Свои колонки (null — недоступно, например моковые без API). */
  custom: { onAdd: () => void; onEdit: (sec: BigTodaySection) => void } | null;
  /** Пункты меню «⋯» секции (массовое закрытие по правилу и т.п.). */
  menuFor: (sec: BigTodaySection) => MenuItem[];
  /** Пункты меню «⋯» карточки. */
  cardMenu?: (c: BigTaskCard) => MenuItem[];
}) {
  const toColumn = (sec: BigTodaySection): KanbanColumn<BigTaskCard> => {
    const isCustom = !!sec.custom;
    return {
      key: sec.key,
      title: sec.title,
      hint: isCustom ? (sec.hint || describeFilters(sec.custom!.filters, groups)) : sec.hint,
      color: TONE[sec.key] ?? 'var(--color-accent)',
      items: sec.cards,
      count: sec.total,
      sum: sec.sum > 0 ? moneyShort(sec.sum) : null,
      menu: [...(isCustom && custom ? [{ label: 'Изменить условия / удалить', onClick: () => custom.onEdit(sec) }] : []), ...menuFor(sec)],
      emptyText: isCustom ? 'Сейчас ничего не подходит.' : 'Пусто — всё разобрано.',
      more: sec.total > sec.cards.length ? `Показаны первые ${sec.cards.length} из ${rub.format(sec.total)} — уточните фильтр` : null,
    };
  };
  const std = sections.filter(s => !s.custom).map(toColumn);
  const mine = sections.filter(s => s.custom).map(toColumn);

  // Общая доска (components/kanban/KanbanBoard, ТЗ 08.12, этап 4): свои колонки — группой справа с плиткой «+ Своя колонка»,
  // на телефоне — одна колонка + чипы. Перетаскивания в «Сегодня» нет (секции считаются по правилам, а не по колонке).
  return (
    <KanbanBoard<BigTaskCard>
      columns={std}
      custom={custom || mine.length ? { columns: mine, onAdd: custom?.onAdd, addDisabled: mine.length >= MAX_CUSTOM_COLUMNS } : null}
      itemKey={c => c.id}
      width="fixed"
      ariaLabel="Секция «Сегодня»"
      select={select}
      renderCard={(c, ctx) => (
        <BigTaskCardView card={c} onOpen={onOpen} selected={ctx.selected} onSelect={ctx.onSelect} menu={cardMenu?.(c)} />
      )}
    />
  );
}

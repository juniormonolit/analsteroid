'use client';
// «Сегодня» колонками (владелец 18.11: вертикальные секции не понравились — «как в повторке»): секция = колонка на всю
// высоту, карточки листаются внутри, доска — горизонтально. Стандартные слева в порядке сервера, «Свои колонки» —
// отдельной группой справа с плиткой «+ Своя колонка».
import type { SelectApi as SelectApiOf } from '@/components/kanban/useSelection';
import { ColumnHeader as ColumnHeaderBase, SelectAllButton as SelectAllBase, type MenuItem } from '@/components/kanban/ColumnHeader';
import type { BigTaskCard, BigTodaySection } from '../engine/types';
import { BigTaskCardView } from './BigTaskCardView';
import { AddColumnTile, MAX_CUSTOM_COLUMNS } from './CustomColumnModal';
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

export function TodayColumns({ sections, groups, onOpen, select, custom, menuFor }: {
  sections: BigTodaySection[];
  groups: { id: number; short: string }[];
  onOpen: (c: BigTaskCard) => void;
  select: SelectApi | null;
  /** Свои колонки (null — недоступно, например моковые без API). */
  custom: { onAdd: () => void; onEdit: (sec: BigTodaySection) => void } | null;
  /** Пункты меню «⋯» секции (массовое закрытие по правилу и т.п.). */
  menuFor: (sec: BigTodaySection) => MenuItem[];
}) {
  const std = sections.filter(s => !s.custom);
  const mine = sections.filter(s => s.custom);

  const renderSec = (sec: BigTodaySection) => {
    const isCustom = !!sec.custom;
    const menu = [...(isCustom && custom ? [{ label: 'Изменить условия / удалить', onClick: () => custom.onEdit(sec) }] : []), ...menuFor(sec)];
    const hint = isCustom ? (sec.hint || describeFilters(sec.custom!.filters, groups)) : sec.hint;
    return (
      <section key={sec.key} data-today={sec.key} className="flex h-full w-80 max-w-[85vw] shrink-0 flex-col gap-2 rounded-xl bg-[var(--color-bg-surface)] p-2">
        <ColumnHeader title={sec.title} hint={hint} total={sec.total} sum={sec.sum} custom={isCustom}
          color={TONE[sec.key] ?? 'var(--color-accent)'} menu={menu}>
          {select && <SelectAllButton cards={sec.cards} select={select} />}
        </ColumnHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overflow-x-hidden">
          {sec.cards.map(c => (
            <BigTaskCardView key={`${sec.key}:${c.id}`} card={c} onOpen={onOpen}
              selected={select ? select.has(c.id) : null} onSelect={select ? () => select.toggle(c) : undefined} />
          ))}
          {sec.total === 0 && <div className="px-2 py-3 text-xs text-[var(--color-text-muted)]">{isCustom ? 'Сейчас ничего не подходит.' : 'Пусто — всё разобрано.'}</div>}
          {sec.total > sec.cards.length && (
            <div className="px-2 py-2 text-xs text-[var(--color-text-muted)]">Показаны первые {sec.cards.length} из {rub.format(sec.total)} — уточните фильтр</div>
          )}
        </div>
      </section>
    );
  };

  return (
    <div className="relative min-h-[75dvh] min-w-0 flex-1 px-4 pb-4 pt-3 sm:min-h-0 sm:px-6">
      <div className="scroll-x h-full">
        <div className="flex h-full items-stretch gap-3">
          {std.length > 0 && (
            <div className="flex h-full shrink-0 flex-col gap-2">
              {custom && <div className="sticky left-0 w-max px-1 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">Стандартные</div>}
              <div className="flex min-h-0 flex-1 items-stretch gap-3">{std.map(renderSec)}</div>
            </div>
          )}
          {/* Свои колонки — отдельной группой, пунктир слева (как в повторке). */}
          {(custom || mine.length > 0) && (
            <div className="ml-1 flex h-full shrink-0 flex-col gap-2 border-l border-dashed border-[var(--color-border)] pl-4 sm:ml-2 sm:pl-5">
              <div className="sticky left-0 w-max px-1 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
                Свои колонки <span className="font-normal normal-case tracking-normal">· по вашим условиям</span>
              </div>
              <div className="flex min-h-0 flex-1 items-stretch gap-3">
                {mine.map(renderSec)}
                {custom && <AddColumnTile disabled={mine.length >= MAX_CUSTOM_COLUMNS} onClick={custom.onAdd} />}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

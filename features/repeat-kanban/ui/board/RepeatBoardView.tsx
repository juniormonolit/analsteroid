'use client';
// Доска повторки на общем канбане (ТЗ 08.12 «единый канбан», этап 3): components/kanban/KanbanBoard — лента колонок с
// затуханием, телефон «одна колонка + чипы» (решение владельца 08.12), «Выбрать» с «Выбрать показанные». Здесь — конфиг
// сущности «заказчик»: колонки по данным (перетаскивания нет и не будет — колонки считаются по отгрузкам, стадиям и
// звонкам), группы «Пул · Дозвон · Повторная воронка · Разбор · Скрытые», потенциал/сумма в шапке, автобрак колонки,
// «Показать ещё» (сервер отдаёт по 40) и строка «Итого» под колонкой (владелец 20.10).
import { KanbanBoard, type DragAttempt, type KanbanColumn, type KanbanGroup } from '@/components/kanban/KanbanBoard';
import type { SelectApi } from '@/components/kanban/useSelection';
import { COLUMNS, TOUCHES, type ColumnDef } from '../../engine/config';
import type { KanbanCard, KanbanColumn as RepeatColumn, RepeatBoard } from '../../engine/board';
import { AutoBrakButton } from '../AutoBrak';
import { canSelectCol, money, moneyShort, rub } from './format';
import { CardFor, type CardHandlers } from './RepeatCard';

/** Подсказка на попытку перетащить карточку (жалоба 11.12: «не могу карточку из Отказ в Проверено перетащить, всё
 *  сдвигается»). Карточки на доске повторных двигаются сами — объясняем, чем сделать то, что хотели. */
export function dragAttemptText(a: DragAttempt): string {
  if (a.toCustom) return 'Свои колонки собираются сами — по условиям колонки, карточку туда не перенести. Нужна другая выборка — «⋯» у колонки → «Изменить условия».';
  if (a.from === 'review') return 'Карточки не перетаскиваются — двигаются сами. Отказ решается кнопкой «Разобрать» на карточке: подтвердить брак, ещё попытки или вернуть менеджеру.';
  return 'Карточки не перетаскиваются — двигаются сами по отгрузкам, стадиям сделок и звонкам. Действия — кнопками на карточке и в её окне.';
}

export const GROUPS: KanbanGroup[] = [
  { key: 'pool', title: 'Пул', hint: 'Нет открытой повторной сделки' },
  { key: 'touch', title: 'Дозвон', hint: `Взят в работу → до ${TOUCHES} попыток связаться (по дням)` },
  { key: 'stage', title: 'Повторная воронка', hint: 'Сделка в работе' },
  { key: 'review', title: 'Разбор', hint: 'Отказы и брак' },
  { key: 'hidden', title: 'Скрытые', hint: 'Скрыты из пула до даты' },
];

const toneOf = (def: ColumnDef) => (def.key === 'brak' ? 'var(--color-negative)' : def.key === 'review' ? '#e69138' : def.key === 'touch_3' ? '#6aa84f' : 'var(--color-accent)');

/** В воронке итог — сумма сделок (реальные деньги), в пуле и попытках — потенциал (ожидание). */
function moneyLineOf(def: ColumnDef, col: RepeatColumn | undefined) {
  if (!col) return null;
  if (def.group === 'stage') return col.sum > 0 ? `сделки ${money(col.sum)}` : null;
  return col.potential > 0 ? `потенциал ${moneyShort(col.potential)}` : null;
}

export function RepeatBoardView({ data, h, select, onMore, jumpTo, onDragAttempt }: {
  data: RepeatBoard | undefined;
  h: CardHandlers;
  select: SelectApi<KanbanCard, string> | null;
  /** «Показать ещё» — следующие 40 карточек колонки. */
  onMore: (key: ColumnDef['key']) => void;
  jumpTo: { key: string; seq: number } | null;
  /** Попытка перетащить карточку — показать подсказку (dragAttemptText). */
  onDragAttempt?: (a: DragAttempt) => void;
}) {
  const byKey = new Map((data?.columns ?? []).map(c => [c.key, c]));
  const columns: KanbanColumn<KanbanCard>[] = COLUMNS.map(def => {
    const col = byKey.get(def.key);
    const moneyLine = moneyLineOf(def, col);
    return {
      key: def.key,
      title: def.title,
      hint: def.hint,
      color: toneOf(def),
      group: def.group,
      items: col?.cards ?? [],
      count: col?.total ?? 0,
      sum: moneyLine,
      selectable: canSelectCol(def.key),
      emptyText: 'Пусто',
      headerExtra: h.onAutoBrak && def.key !== 'brak' && def.key !== 'hidden'
        ? <AutoBrakButton hidden={h.brakHidden[def.key] ?? 0} onClick={() => h.onAutoBrak!(def.key, def.title)} /> : null,
      after: col && col.total > col.cards.length ? (
        <button type="button" onClick={() => onMore(def.key)}
          className="min-h-11 shrink-0 rounded-lg text-sm text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]">
          Показать ещё · осталось {rub.format(col.total - col.cards.length)}
        </button>
      ) : null,
      // «Итого» под колонкой (владелец 20.10): одна строка в одном порядке у всех колонок.
      footer: col && col.total > 0 ? (
        <div className="border-t border-[var(--color-border)] px-1 pt-1.5 text-[11px] leading-snug text-[var(--color-text-muted)]">
          <span className="font-semibold text-[var(--color-text)]">Итого {rub.format(col.total)}</span>
          {moneyLine && <> · {moneyLine}</>}
          {col.avgAgeDays !== null && <> · ср. {col.avgAgeDays} дн.</>}
          {col.overdue > 0 && <> · <span className="text-[var(--color-negative)]">просрочено {col.overdue}</span></>}
          {col.noTask > 0 && <> · без задачи {col.noTask}</>}
          {col.sleeping > 0 && <> · спит {col.sleeping}</>}
        </div>
      ) : null,
    };
  });
  return (
    <KanbanBoard<KanbanCard, string>
      columns={columns}
      groups={GROUPS}
      itemKey={c => c.clientKey}
      selectKey={c => c.clientKey}
      select={select}
      width="wide"
      ariaLabel="Колонка"
      jumpTo={jumpTo}
      onDragAttempt={onDragAttempt}
      renderCard={c => <CardFor c={c} h={h} />} />
  );
}

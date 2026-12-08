'use client';
// Карточка задачи большого чека (решение владельца 18.11: «информативнее битриксовой» — максимум
// без перехода в Битрикс). Порядок строк по важности: что и на сколько → стадия сделки →
// клиент и исполнитель → стадия сделки → сигналы одной строкой (статус, дни в колонке, звонки, ответ по связанным).
// Компоновка 18.11 (план Fable): 4 строки вместо 7, № и дата создания — в подсказке, полоса-сигнал слева.
// С 08.12 (ТЗ «единый канбан», этап 4) корпус — общий components/kanban/KanbanCard (клик/выбор/перетаскивание, полоса,
// точка «новое», галочка, меню «⋯» по наведению); здесь — только строки содержимого больших.
import { Clock, Link2, Phone, PhoneOff } from 'lucide-react';
import { KanbanCard } from '@/components/kanban/KanbanCard';
import type { MenuItem } from '@/components/kanban/ColumnHeader';
import type { BigTaskCard } from '../engine/types';
import { STATE_META, cardAmount, fmtD, money, shortName } from './format';
import { CardNoteLine, FreshChip, NextActivityChip } from '@/components/kanban/CardChips';

/** Клиент сделки, если движок его отдаёт (поле может прийти позже контракта: строка или { name }). */
function clientName(card: BigTaskCard): string | null {
  const c = (card as BigTaskCard & { client?: unknown }).client;
  if (typeof c === 'string') return c.trim() || null;
  if (c && typeof c === 'object' && 'name' in c && typeof (c as { name: unknown }).name === 'string') return (c as { name: string }).name.trim() || null;
  return null;
}

export function BigTaskCardView({ card, onOpen, draggable, onDragStart, onDragEnd, dragging, selected = null, onSelect, menu }: {
  card: BigTaskCard;
  onOpen: (card: BigTaskCard) => void;
  /** Режим выделения: null — выключен; нажатие по карточке отмечает её, а не открывает. */
  selected?: boolean | null;
  onSelect?: () => void;
  draggable?: boolean;
  onDragStart?: (card: BigTaskCard) => void;
  onDragEnd?: () => void;
  dragging?: boolean;
  /** Меню «⋯» карточки (открыть, в Битрикс, ссылка; у РОПа — перенести, закрыть). Пусто — кнопки нет. */
  menu?: MenuItem[];
}) {
  const amount = cardAmount(card);
  const state = STATE_META[card.state];
  const calls = card.calls;
  const answered = card.related.filter(r => r.state === 'control' || r.state === 'done').length;
  const closed = card.deal?.closed ?? null;
  const client = clientName(card);
  const fresh = card.fresh?.kinds.length ? card.fresh : null;

  return (
    <KanbanCard
      id={card.id}
      onOpen={() => onOpen(card)}
      titleAttr={`№ ${card.id} · создана ${fmtD(card.createdAt)} · ${card.title}`}
      title={<span className="line-clamp-2">{card.productGroup ?? card.title}</span>}
      amount={amount != null ? money(amount) : null}
      amountTitle={card.deal ? 'Сумма сделки' : 'Сумма из задачи'}
      // Полоса-сигнал слева: застряла — красная, ждёт контроля — акцентная.
      signal={card.stuck ? 'negative' : card.state === 'control' ? 'accent' : null}
      // «Новое» с прошлого открытия (владелец 25.11): точка в углу + один чип самого важного в строке сигналов.
      fresh={!!fresh}
      selected={selected}
      onSelect={onSelect}
      draggable={!!draggable}
      dragging={!!dragging}
      onDragStart={() => onDragStart?.(card)}
      onDragEnd={onDragEnd}
      menu={menu}
      menuReveal
    >
      {/* Кто: клиент · исполнитель · проект */}
      <div className="flex min-w-0 items-center gap-1.5 text-[var(--color-text-secondary)]">
        {client && <span className="min-w-0 truncate" title={`Клиент: ${client}`}>{client}</span>}
        {client && <span aria-hidden className="shrink-0 text-[var(--color-text-muted)]">·</span>}
        <span className={`truncate ${client ? 'shrink-0 max-w-[45%]' : 'min-w-0'}`} title={`Исполнитель: ${card.responsible.name}`}>{shortName(card.responsible.name)}</span>
        <span className="ml-auto shrink-0 rounded border border-[var(--color-border)] px-1 text-[10px] font-medium uppercase tracking-wide text-[var(--color-text-muted)]" title="Проект">{card.groupShort}</span>
      </div>

      {/* Стадия сделки и итог */}
      {(card.deal || closed) && (
        <div className="flex min-w-0 items-center gap-1">
          {closed === 'won' && <span className="rounded bg-[var(--color-positive)]/15 px-1.5 py-0.5 font-semibold text-[var(--color-positive)]">сделка выиграна</span>}
          {closed === 'lost' && <span className="rounded bg-[var(--color-negative-soft)] px-1.5 py-0.5 font-semibold text-[var(--color-negative)]">сделка проиграна</span>}
          {card.deal && !closed && (
            <span className="inline-flex min-w-0 items-center gap-1 text-[var(--color-text-secondary)]" title={`Стадия сделки: ${card.deal.stageName}`}>
              <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-accent)]" /><span className="truncate">{card.deal.stageName}</span>
            </span>
          )}
          {/* «Дело на» (Попов 07.12) — справа от стадии: просрочено красным, сегодня акцентом, нет дела серым. */}
          {card.deal && !closed && <span className="ml-auto shrink-0 pl-1"><NextActivityChip deal={card.deal} /></span>}
        </div>
      )}

      {/* Комментарий РОПа к карточке (Осипов 25.11). */}
      {card.note && <CardNoteLine note={card.note} />}

      {/* Сигналы одной строкой, порядок постоянный (глаз идёт по одной вертикали): статус · дни · звонки · ответ */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        {fresh && <FreshChip fresh={fresh} />}
        <span className={`rounded px-1.5 py-0.5 font-medium ${state.cls}`}>{state.label}</span>
        <span className={`inline-flex items-center gap-0.5 tabular-nums ${card.stuck ? 'font-semibold text-[var(--color-negative)]' : 'text-[var(--color-text-muted)]'}`}
          title={card.stuck ? `${card.daysInColumn} дн. в колонке — дольше нормы` : `${card.daysInColumn} дн. в этой колонке`}>
          <Clock size={11} aria-hidden />{card.daysInColumn} дн.
        </span>
        {calls && (calls.total > 0 ? (
          <span className="inline-flex items-center gap-0.5 tabular-nums text-[var(--color-text-muted)]" title={`Звонков по сделке после постановки задачи: ${calls.total}; разговоры длиннее 20 с — ${Math.round(calls.talkSeconds / 60)} мин`}>
            <Phone size={11} aria-hidden />{calls.total} · {Math.round(calls.talkSeconds / 60)} мин
          </span>
        ) : (
          <span className="inline-flex items-center gap-0.5 font-medium text-[var(--color-warning)]" title="После постановки задачи по сделке не звонили">
            <PhoneOff size={11} aria-hidden />0
          </span>
        ))}
        {card.related.length > 0 && (answered ? (
          // Зелёным — только пока ответ не просмотрен (Fable 25.11), дальше — серым.
          <span className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-medium ${fresh?.kinds.includes('related') ? 'bg-[var(--color-positive)]/15 text-[var(--color-positive)]' : 'bg-[var(--color-bg-hover)] text-[var(--color-text-secondary)]'}`}
            title={`Связанных задач (логист, снабжение): ${card.related.length}, с ответом: ${answered}`}>
            <Link2 size={11} aria-hidden />ответ{card.related.length > 1 ? ` ${answered}/${card.related.length}` : ''}
          </span>
        ) : (
          <span className="inline-flex items-center gap-0.5 text-[var(--color-text-muted)]" title={`Связанных задач: ${card.related.length}, ответа пока нет`}>
            <Link2 size={11} aria-hidden />ждём
          </span>
        ))}
      </div>
    </KanbanCard>
  );
}


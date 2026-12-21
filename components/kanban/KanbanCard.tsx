'use client';
// Корпус карточки канбана — общий для всех досок (ТЗ 08.12 «единый канбан», этап 2; образец — BigTaskCardView больших).
// Раздел даёт только содержимое: заголовок, сумму, строки (люди, стадия, цифры, чипы) — слотами; корпус отвечает за
// клик/выделение/перетаскивание, полосу-сигнал слева, точку «новое», галочку режима «Выбрать» и меню «⋯».
//
// API:
//   <KanbanCard
//     id          — data-task-id (и ключ для DnD dataTransfer);
//     onOpen()    — клик по карточке (в режиме «Выбрать» вместо него — onSelect());
//     title       — первая строка слева (жирно, с переносом); titleAttr — подсказка всей карточки;
//     badge       — справа от заголовка (тип задачи, значок синхронизации…); amount — сумма справа жирно (строка);
//     signal      — полоса слева: 'negative' (просрочено/застряла) | 'accent' (ждёт контроля) | 'warning' | null;
//     fresh       — точка «новое» в углу (чип «что нового» раздел кладёт сам в строку сигналов — FreshChip);
//     selected    — null: режим «Выбрать» выключен; true/false — галочка; onSelect() — переключить;
//     draggable/dragging/onDragStart/onDragEnd — перетаскивание мышью (HTML5, как на доске больших);
//     menu        — пункты «⋯» карточки (MenuItem[]); кнопка — соседом кнопки карточки, не внутри (вложенные кнопки нельзя);
//     menuReveal  — «⋯» видна по наведению на карточку (десктоп), на таче — всегда (класс hover-reveal, правило 5; как CardMenu ПП);
//     compact     — узкая ячейка (неделя): меньше отступы и шрифт заголовка;
//     variant     — 'button' (по умолчанию: вся карточка — одна кнопка) | 'panel' (этап 3, повторка: внутри карточки свои
//                   ссылки и кнопки — вложенные кнопки нельзя, поэтому карточка — <article>, открывает её ЗАГОЛОВОК,
//                   галочка «Выбрать» — отдельная кнопка; перетаскивания у panel нет);
//     children    — строки под заголовком.
//   />
import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import { ColumnMenu, type MenuItem } from './ColumnHeader';

export type CardSignal = 'negative' | 'accent' | 'warning' | null;

const SIGNAL_BG: Record<Exclude<CardSignal, null>, string> = {
  negative: 'bg-[var(--color-negative)]',
  accent: 'bg-[var(--color-accent)]',
  warning: 'bg-[var(--color-warning)]',
};

export function KanbanCard({ id, onOpen, title, titleAttr, badge, amount, amountTitle, signal = null, fresh = false, selected = null, onSelect,
  draggable = false, dragging = false, onDragStart, onDragEnd, menu, menuReveal = false, compact = false, variant = 'button', children, after }: {
  id: number | string;
  onOpen: () => void;
  title: ReactNode;
  titleAttr?: string;
  badge?: ReactNode;
  amount?: string | null;
  amountTitle?: string;
  signal?: CardSignal;
  fresh?: boolean;
  selected?: boolean | null;
  onSelect?: () => void;
  draggable?: boolean;
  dragging?: boolean;
  onDragStart?: () => void;
  onDragEnd?: () => void;
  menu?: MenuItem[];
  menuReveal?: boolean;
  compact?: boolean;
  variant?: 'button' | 'panel';
  children?: ReactNode;
  /** Под карточкой, вне её кнопки (свои кнопки действий: «Принять» / «На доработку»). */
  after?: ReactNode;
}) {
  const selecting = selected !== null && !!onSelect;
  const hasMenu = !!menu?.length && !selecting;
  const menuBtn = hasMenu && (
    <span className="absolute right-1 top-1.5">
      <ColumnMenu items={menu!} label="Действия с карточкой" className={`text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] ${menuReveal ? 'hover-reveal data-[state=open]:opacity-100' : ''}`} />
    </span>
  );
  const checkBox = selecting && (
    <span aria-hidden className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border ${selected ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'border-[var(--color-border-strong)] bg-[var(--color-bg)]'}`}>
      {selected && <Check size={12} strokeWidth={3} />}
    </span>
  );
  if (variant === 'panel') {
    return (
      <div className={`relative min-w-0 shrink-0 ${hasMenu && menuReveal ? 'group' : ''}`} data-task-id={id}>
        <article title={titleAttr}
          className={`group relative flex w-full min-w-0 flex-col gap-1 overflow-hidden rounded-lg border bg-[var(--color-bg)] text-left text-xs shadow-sm transition hover:border-[var(--color-border-strong)] hover:shadow ${compact ? 'p-2 pl-2.5' : 'p-2.5 pl-3'} ${selected ? 'border-[var(--color-accent)] ring-2 ring-[var(--color-accent)]' : signal === 'negative' ? 'border-[var(--color-negative)]/50' : 'border-[var(--color-border)]'}`}>
          {signal && <span aria-hidden className={`absolute inset-y-0 left-0 w-[3px] ${SIGNAL_BG[signal]}`} />}
          {fresh && <span aria-hidden className={`absolute top-1 h-2 w-2 rounded-full bg-[var(--color-accent)] ring-2 ring-[var(--color-bg)] ${hasMenu ? 'right-7' : 'right-1'}`} />}
          <div className={`flex min-w-0 items-start justify-between gap-2 ${hasMenu ? 'pr-5' : ''}`}>
            {selecting && (
              <button type="button" onClick={onSelect} aria-pressed={!!selected} aria-label={selected ? 'Снять выбор' : 'Выбрать'} className="tap-target inline-flex shrink-0 rounded outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]">{checkBox}</button>
            )}
            <button type="button" onClick={() => (selecting ? onSelect!() : onOpen())} aria-pressed={selecting ? !!selected : undefined}
              lang="ru" className={`min-w-0 flex-1 break-words rounded-sm text-left font-semibold leading-snug text-[var(--color-text)] decoration-dotted underline-offset-2 outline-none [hyphens:auto] hover:text-[var(--color-accent)] hover:underline focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${compact ? 'text-[13px]' : 'text-sm'}`}>
              {title}
            </button>
            {badge}
            {amount && (
              <span className="shrink-0 whitespace-nowrap text-sm font-bold tabular-nums text-[var(--color-text)]" title={amountTitle}>{amount}</span>
            )}
          </div>
          {children}
        </article>
        {after}
        {menuBtn}
      </div>
    );
  }
  return (
    <div className={`relative min-w-0 shrink-0 ${dragging ? 'opacity-40' : ''} ${hasMenu && menuReveal ? 'group' : ''}`} data-task-id={id}>
      <button
        type="button"
        onClick={() => (selecting ? onSelect!() : onOpen())}
        aria-pressed={selecting ? !!selected : undefined}
        draggable={draggable && !selecting}
        onDragStart={e => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(id)); onDragStart?.(); }}
        onDragEnd={() => onDragEnd?.()}
        title={titleAttr}
        className={`group relative flex w-full min-w-0 flex-col gap-1 overflow-hidden rounded-lg border bg-[var(--color-bg)] text-left text-xs shadow-sm outline-none transition hover:border-[var(--color-border-strong)] hover:shadow focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] active:scale-[0.99] ${compact ? 'p-2 pl-2.5' : 'p-2.5 pl-3'} ${selected ? 'border-[var(--color-accent)] ring-2 ring-[var(--color-accent)]' : signal === 'negative' ? 'border-[var(--color-negative)]/50' : 'border-[var(--color-border)]'} ${draggable && !selecting ? 'cursor-grab' : 'cursor-pointer'}`}
      >
        {signal && <span aria-hidden className={`absolute inset-y-0 left-0 w-[3px] ${SIGNAL_BG[signal]}`} />}
        {fresh && <span aria-hidden className={`absolute top-1 h-2 w-2 rounded-full bg-[var(--color-accent)] ring-2 ring-[var(--color-bg)] ${hasMenu ? 'right-7' : 'right-1'}`} />}
        <div className={`flex min-w-0 items-start justify-between gap-2 ${hasMenu ? 'pr-5' : ''}`}>
          {checkBox}
          {/* Узкая колонка (неделя): русские переносы с дефисом вместо разрыва посреди слова. */}
          <span lang="ru" className={`min-w-0 flex-1 break-words font-semibold leading-snug text-[var(--color-text)] [hyphens:auto] ${compact ? 'text-[13px]' : 'text-sm'}`}>{title}</span>
          {badge}
          {amount && (
            <span className="shrink-0 whitespace-nowrap text-sm font-bold tabular-nums text-[var(--color-text)]" title={amountTitle}>{amount}</span>
          )}
        </div>
        {children}
      </button>
      {after}
      {menuBtn}
    </div>
  );
}

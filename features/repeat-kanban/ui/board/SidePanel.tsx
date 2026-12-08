'use client';
// Карточка канбана рядом с карточкой клиента (?card=) — вынесено из RepeatKanbanPage.tsx (ТЗ 08.12, этап 3).
import { CheckSquare, Plus } from 'lucide-react';
import { DealTaskButton } from '@/features/tasker/ui/create/DealTaskButton';
import { COLUMNS } from '../../engine/config';
import type { KanbanCard } from '../../engine/board';
import { canTaskCol } from './format';
import { CardFor, type CardHandlers } from './RepeatCard';

/** Карточка канбана рядом с карточкой клиента (владелец 21.10: «давай её целиком тут магнитить»):
 *  та же карточка, что на доске, — со всеми данными, задачей, комментарием и кнопками. На телефоне
 *  (полоса под карточкой клиента) — с ограничением высоты и своей прокруткой. */
export function KanbanSideActions({ c, h }: { c: KanbanCard; h: CardHandlers }) {
  const def = COLUMNS.find(x => x.key === c.column);
  return (
    <div className="flex max-h-[calc(100dvh-24px)] flex-col gap-1.5 overflow-y-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-2 shadow-2xl">
      <div className="px-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--color-accent)]">Канбан повторных · {def?.title ?? c.column}</div>
      <CardFor c={c} h={h} />
      {/* Задача в Задачник по открытой повторной сделке (владелец 26.11: «и из канбана повторки тоже»). */}
      {h.canManage && <DealTaskButton dealId={c.deal?.dealId} label="Задача в Задачник"
        className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-[var(--color-border)] px-3 text-[12.5px] hover:bg-[var(--color-bg-hover)] sm:min-h-9" />}
    </div>
  );
}

/** Главное действие карточки канбана — в строке статуса шапки карточки клиента (аудит 23.10): то же, что
 *  главная кнопка на доске; остальное (меню, задача, комментарий) — по «Канбан ▾». */
export function KanbanPrimary({ c, h }: { c: KanbanCard; h: CardHandlers }) {
  if (!h.canManage) return null;
  const btn = 'inline-flex min-h-9 items-center gap-1 rounded-md px-2.5 text-[12.5px] font-medium hover:opacity-90 active:scale-[0.98]';
  if (c.task?.state === 'control') return <button type="button" onClick={() => h.onAct('accept_task', c)} className={`${btn} bg-[#38761d] text-white`}><CheckSquare size={13} /> Принять задачу…</button>;
  if (c.column === 'review') return <button type="button" onClick={() => h.onReview(c)} className={`${btn} bg-[var(--color-accent)] text-[var(--color-text-inverse)]`}>{c.dozvonFail ? 'Разобрать: 3 попытки' : 'Разобрать отказ'}</button>;
  if (c.column === 'hidden') return <button type="button" onClick={() => h.onAct('unhide', c)} className={`${btn} border border-[var(--color-border)] text-[var(--color-text-secondary)]`}>Вернуть в пул</button>;
  if (c.column === 'brak') return <button type="button" onClick={() => h.onUnbrak(c)} className={`${btn} border border-[var(--color-border)] text-[var(--color-text-muted)]`}>Снять брак</button>;
  if (!canTaskCol(c.column)) return null;
  const label = c.deal ? 'Задача' : c.lastLost ? 'Вернуть сделку + задача' : 'Сделка + задача';
  return <button type="button" onClick={() => h.onTask(c)} className={`${btn} bg-[var(--color-accent-soft)] text-[var(--color-accent)]`}><Plus size={13} /> {label}</button>;
}

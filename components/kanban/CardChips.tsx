'use client';
// Чипы карточки доски — общие для канбанов (ТЗ 08.12 «единый канбан», этап 1; вынесены из канбана больших):
// «новое» с прошлого открытия, «дело на», строка комментария РОПа. Данные — в форме больших (BigFresh, BigTaskNote,
// BigDealInfo); повторка и Задачник приводят к ним свои (этапы 2–3).
import { ArrowUpRight, Eye, Link2, MessageCircle, RotateCcw, Sparkles, StickyNote } from 'lucide-react';
import type { BigFreshKind, BigTaskNote } from '@/features/big-deals-kanban/engine/types';
import { fmtDT } from '@/features/big-deals-kanban/ui/format';

export { NextActivityChip } from './NextActivity';

/** Виды «нового»: у больших — chat/related/control/stage; Задачник (этап 2) добавил task (новая задача) и returned
 *  (вернули на доработку). Порядок в kinds — по важности, раздел кладёт его сам. */
export type FreshKind = BigFreshKind | 'task' | 'returned';
export interface FreshInfo { kinds: FreshKind[]; chatAuthor?: string | null; since: string }

/** Чип «новое» — только самое важное из видов (порядок в fresh.kinds — по важности). */
export function FreshChip({ fresh }: { fresh: FreshInfo }) {
  const k = fresh.kinds[0];
  const since = new Date(fresh.since).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const more = fresh.kinds.length > 1 ? ` (+ ещё ${fresh.kinds.length - 1})` : '';
  const meta = {
    chat: { I: MessageCircle, label: 'сообщение', title: `Новое сообщение в чате задачи${fresh.chatAuthor ? ` — ${fresh.chatAuthor}` : ''}` },
    related: { I: Link2, label: 'ответ', title: 'Новое в связанной задаче (логист, снабжение)' },
    control: { I: Eye, label: 'на контроль', title: 'Задача пришла на контроль' },
    stage: { I: ArrowUpRight, label: 'стадия', title: 'Сменилась стадия сделки' },
    task: { I: Sparkles, label: 'новая', title: 'Новая задача' },
    returned: { I: RotateCcw, label: 'на доработку', title: 'Задачу вернули на доработку' },
  }[k];
  return (
    <span className="inline-flex items-center gap-0.5 rounded bg-[var(--color-accent)] px-1.5 py-0.5 font-semibold text-[var(--color-text-inverse)]" title={`${meta.title}${more} — с вашего прошлого открытия (${since})`}>
      <meta.I size={11} aria-hidden />{meta.label}
    </span>
  );
}

/** Строка комментария на карточке доски. */
export function CardNoteLine({ note }: { note: BigTaskNote }) {
  return (
    <div className="flex min-w-0 items-start gap-1 rounded bg-[var(--color-warning)]/10 px-1.5 py-1 text-[11.5px] leading-snug text-[var(--color-text)]"
      title={`${note.text}\n— ${note.author ?? ''}, ${fmtDT(note.at)}`}>
      <StickyNote size={11} className="mt-[2px] shrink-0 text-[var(--color-warning)]" aria-hidden />
      <span className="line-clamp-2 min-w-0 whitespace-pre-wrap break-words">{note.text}</span>
    </div>
  );
}

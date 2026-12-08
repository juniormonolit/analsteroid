'use client';
// «Дело на» — на какую дату у менеджера стоит ближайшее дело по сделке (Попов 07.12). Данные — card.deal.nextActivity
// (снимок доски, определение общее с колонкой «Дело на» отчётов: lib/reports/nextActivity.ts).
// Просрочено — красным, сегодня — акцентом, нет дела — серым. Закрытая сделка / неизвестно — ничего не рисуем.
import { CalendarClock } from 'lucide-react';
import type { BigDealInfo } from '@/features/big-deals-kanban/engine/types';

const mskDay = (ms: number) => new Date(ms + 3 * 3600_000).toISOString().slice(0, 10);
const fmtDay = (d: Date) => d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', ...(d.getFullYear() !== new Date().getFullYear() ? { year: '2-digit' as const } : {}), timeZone: 'Europe/Moscow' });
const fmtTime = (d: Date) => d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });
const fmtFull = (d: Date) => d.toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });

type Tone = 'overdue' | 'today' | 'future' | 'none';
interface View { tone: Tone; at: Date | null; what: string; title: string }

/** null — показывать нечего (сделка закрыта, нет сделки, данных нет). */
/** Нужны только closed и nextActivity — Задачник передаёт свою «сделку сейчас» (TaskerDealLive). */
export type NextActivityDeal = Pick<BigDealInfo, 'closed' | 'nextActivity'>;

export function nextActivityView(deal: NextActivityDeal | null | undefined): View | null {
  const na = deal?.nextActivity;
  if (!deal || deal.closed || !na) return null;
  const what = [na.type, na.name].filter(Boolean).join(' · ');
  if (!na.at) return { tone: 'none', at: null, what, title: 'Открытых дел со сроком по сделке нет (задачи модуля «Задачи» не считаются)' };
  const at = new Date(na.at);
  const now = Date.now();
  const tone: Tone = at.getTime() < now ? 'overdue' : mskDay(at.getTime()) === mskDay(now) ? 'today' : 'future';
  const head = tone === 'overdue' ? 'Дело просрочено' : 'Ближайшее дело менеджера';
  return { tone, at, what, title: `${head}: ${fmtFull(at)} МСК${what ? ` — ${what}` : ''}` };
}

const TONE_CLS: Record<Tone, string> = {
  overdue: 'font-semibold text-[var(--color-negative)]',
  today: 'font-semibold text-[var(--color-accent)]',
  future: 'text-[var(--color-text-secondary)]',
  none: 'text-[var(--color-text-muted)]',
};

/** Компактно для карточки доски: «дело 08.12» / «дело сегодня» / «нет дела». */
export function NextActivityChip({ deal }: { deal: NextActivityDeal | null | undefined }) {
  const v = nextActivityView(deal);
  if (!v) return null;
  return (
    <span className={`inline-flex items-center gap-0.5 whitespace-nowrap tabular-nums ${TONE_CLS[v.tone]}`} title={v.title}>
      <CalendarClock size={11} aria-hidden />
      {v.at ? `дело ${v.tone === 'today' ? 'сегодня' : fmtDay(v.at)}` : 'нет дела'}
    </span>
  );
}

/** Полная строка для шапки окна задачи: «Дело на: 08.12 14:00 · Звонок · тема». */
export function NextActivityLine({ deal, className = '', label = true }: {
  deal: NextActivityDeal | null | undefined; className?: string;
  /** false — без иконки и «Дело на:» (подпись уже есть у поля, DealSection). */
  label?: boolean;
}) {
  const v = nextActivityView(deal);
  if (!v) return null;
  return (
    <span className={`inline-flex min-w-0 max-w-full items-center gap-1 ${className}`} title={v.title}>
      {label && <CalendarClock size={12} aria-hidden className="shrink-0 text-[var(--color-text-muted)]" />}
      {label && <span className="shrink-0 text-[var(--color-text-muted)]">Дело на:</span>}
      {v.at ? (
        <span className={`shrink-0 tabular-nums ${TONE_CLS[v.tone]}`}>
          {v.tone === 'today' ? 'сегодня' : fmtDay(v.at)} {fmtTime(v.at)}{v.tone === 'overdue' ? ' (просрочено)' : ''}
        </span>
      ) : <span className={TONE_CLS.none}>нет дела</span>}
      {v.at && v.what && <span className="min-w-0 truncate text-[var(--color-text-secondary)]">· {v.what}</span>}
    </span>
  );
}

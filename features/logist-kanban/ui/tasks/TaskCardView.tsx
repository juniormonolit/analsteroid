'use client';
// Карточки доски логиста. TaskCardView — задача-запрос (v2) на доске, во вкладке сделки и в ЛК: товарная группа и объём крупно, адрес (самовывоз —
// бейджем), заказчик, срок, цикл, «вопрос менеджеру», исход сделки, менеджер → логист. Клик — открыть шторку задачи.
import { CheckCircle2, Clock, MessageCircleQuestion, RotateCcw } from 'lucide-react';
import type { LogistTask } from '../../engine/tasks/contract';
import { deadlineText, fmtDT, headline, money, overdueOf, shortName, statusBadge } from './format';

export function TaskCardView({ task: t, onOpen, showStatus = false, forManager = false }: {
  task: LogistTask; onOpen: (t: LogistTask) => void;
  /** Бейдж статуса (там, где нет колонок: сделка, ЛК). */
  showStatus?: boolean;
  /** Подписи с точки зрения менеджера («ответ пришёл — примите»). */
  forManager?: boolean;
}) {
  const dl = deadlineText(t);
  const badge = showStatus ? statusBadge(t, forManager) : null;
  return (
    <button type="button" onClick={() => onOpen(t)} data-task-id={t.id}
      className={`flex w-full min-w-0 flex-col gap-1.5 rounded-lg border bg-[var(--color-bg)] p-2.5 text-left text-[13px] text-[var(--color-text)] transition-colors hover:border-[var(--color-border-focus)] ${dl?.late ? 'border-[var(--color-negative)]' : t.waitingManager ? 'border-[var(--color-warning)]' : 'border-[var(--color-border)]'}`}>
      {badge && <span className={`self-start rounded-md px-2 py-0.5 text-[11.5px] font-medium ${badge.cls}`}>{badge.text}</span>}
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-[11px] text-[var(--color-text-muted)]">
        <span className="min-w-0 grow basis-20 truncate" title="Проект снабжения">{t.project.name}</span>
        <span className="ml-auto shrink-0 tabular-nums">№ {t.id}{t.deal ? ` · сделка ${t.deal.id}` : ''}</span>
      </div>
      <div className="line-clamp-2 break-words font-semibold">{headline(t)}</div>
      {!t.title.free && (t.title.pickup || t.title.address) && (
        <div className="flex min-w-0 items-center gap-1.5 text-[12px] text-[var(--color-text-secondary)]">
          {t.title.pickup
            ? <span className="rounded bg-[var(--color-bg-hover)] px-1.5 py-px text-[11px] font-medium" title="«Париж» в адресе — самовывоз">самовывоз</span>
            : <span className="min-w-0 truncate" title="Адрес доставки">{t.title.address}</span>}
        </div>
      )}
      {t.client && <div className="min-w-0 truncate text-[12px] text-[var(--color-text-secondary)]" title="Заказчик">{t.client}</div>}
      {t.goodsSum != null && t.goodsSum > 0 && (
        <div className="min-w-0 text-[12px] text-[var(--color-text-secondary)]" title="Сумма товаров из описания запроса">
          Сумма товаров: <b className="font-medium tabular-nums text-[var(--color-text)]">{money(t.goodsSum)}</b>
        </div>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-[var(--color-text-muted)]">
        {dl && <span className={`inline-flex items-center gap-0.5 ${dl.late ? 'font-semibold text-[var(--color-negative)]' : ''}`}><Clock size={11} aria-hidden />{dl.text}</span>}
        {t.cycles.n > 1 && <span className="inline-flex items-center gap-0.5 text-[var(--color-negative)]" title="Цикл: 1 + возвраты на доработку"><RotateCcw size={11} aria-hidden />цикл {t.cycles.n}</span>}
        {t.waitingManager && <span className="inline-flex items-center gap-0.5 font-medium text-[var(--color-warning)]" title="Последнее сообщение — вопрос логиста, менеджер ещё не ответил"><MessageCircleQuestion size={11} aria-hidden />вопрос менеджеру</span>}
        {t.result && t.bxStatus !== 4 && t.bxStatus !== 5 && <span className="inline-flex items-center gap-0.5 text-[var(--color-positive)]" title="Был ответ-результат"><CheckCircle2 size={11} aria-hidden />был ответ</span>}
        {t.deal?.outcome && <span className={t.deal.outcome === 'sold' ? 'text-[var(--color-positive)]' : 'text-[var(--color-negative)]'}>{t.deal.outcome === 'sold' ? 'сделка продана' : 'сделка забракована'}</span>}
      </div>
      <div className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-[var(--color-text-secondary)]">
        <span className="min-w-0 truncate" title="Менеджер (постановщик)">{shortName(t.manager?.name)}</span>
        <span aria-hidden>→</span>
        <span className={`min-w-0 truncate ${t.logist ? '' : 'italic text-[var(--color-text-muted)]'}`} title="Логист (исполнитель)">{t.logist ? shortName(t.logist.name) : 'не назначен'}</span>
        <span className="ml-auto shrink-0 text-[var(--color-text-muted)]" title="Поставлена">{fmtDT(t.createdAt)}</span>
      </div>
    </button>
  );
}

/** Карточка задачи вне запросов (свои, дебиторка, курьеры, коррекция) — как на доске Битрикса: название, проект,
 *  создана, крайний срок, постановщик, исполнитель, плашка просрочки. */
export function ExtraCardView({ task: t, onOpen }: { task: LogistTask; onOpen: (t: LogistTask) => void }) {
  const late = overdueOf(t);
  const row = (label: string, value: string) => (
    <div className="flex min-w-0 flex-col">
      <dt className="text-[10.5px] leading-tight text-[var(--color-text-muted)]">{label}:</dt>
      <dd className="min-w-0 truncate text-[12px] leading-snug">{value}</dd>
    </div>
  );
  return (
    <button type="button" onClick={() => onOpen(t)} data-task-id={t.id}
      className={`flex w-full min-w-0 flex-col gap-1 rounded-lg border bg-[var(--color-bg)] p-2.5 text-left text-[13px] text-[var(--color-text)] transition-colors hover:border-[var(--color-border-focus)] ${late ? 'border-[var(--color-negative)]' : 'border-[var(--color-border)]'}`}>
      <div className="flex min-w-0 items-start gap-1.5">
        <span className="line-clamp-3 min-w-0 flex-1 break-words font-semibold">{t.title.raw || 'Без названия'}</span>
        <span className="shrink-0 text-[11px] tabular-nums text-[var(--color-text-muted)]">№ {t.id}</span>
      </div>
      <dl className="flex min-w-0 flex-col gap-0.5">
        {row('Проект', t.project.name)}
        {row('Создана', fmtDT(t.createdAt))}
        {row('Крайний срок', t.deadlineAt ? fmtDT(t.deadlineAt) : 'не задан')}
        {row('Постановщик', t.manager?.name ?? '—')}
        {row('Исполнитель', t.logist?.name ?? '—')}
      </dl>
      {late && (
        <span className="self-start rounded bg-[var(--color-negative-soft)] px-1.5 py-px text-[11.5px] font-medium text-[var(--color-negative)]">
          просрочена на {late}
        </span>
      )}
    </button>
  );
}

'use client';
// Плитки над доской логиста (17.12, «как [MLT] Канбан логиста» в Битриксе): новые, возобновлённые, скорость взятия,
// ответа, выполнения, сумма продаж. Считает сервер (engine/tasks/board.ts boardMetrics) по запросам текущего среза
// фильтров за период. Определение — по нажатию на плитку (поповер: на таче title не виден).
// Аудит 19.12 (1.1, 1.3): «Новые задачи» → «Поступило запросов» (не путать с колонкой «Новые» — это поставленные за период);
// на телефоне (< md) плитки свёрнуты в одну строку-сводку «Показатели за …», раскрываются по нажатию.
import { useState } from 'react';
import { ChevronDown, Info } from 'lucide-react';
import { Popover } from '@/components/ui/Popover';
import type { LogistBoardMetrics } from '../../engine/tasks/contract';
import { fmtDate, money, plural, workSpan } from './format';
import { periodShort } from './BoardFilters';

interface Tile { key: string; value: string; label: string; about: string; n?: string }

export function MetricTiles({ m, from, to }: { m: LogistBoardMetrics | null; from: string | null; to: string | null }) {
  const per = from && to ? `за ${from === to ? fmtDate(`${from}T12:00:00+03:00`) : `${fmtDate(`${from}T12:00:00+03:00`)}–${fmtDate(`${to}T12:00:00+03:00`)}`}` : 'за период';
  const [open, setOpen] = useState(false);
  const short = periodShort(from && to ? { from, to } : null);
  const by = (n: number) => `по ${plural(n, 'задаче', 'задачам', 'задачам')}`;
  const tiles: Tile[] = [
    { key: 'created', value: m ? String(m.created) : '—', label: 'Поступило запросов', about: `Запросы, поставленные ${per} (все, в каком бы статусе они сейчас ни были). Не путать с колонкой «Новые» — там запросы, которые сейчас ещё не начаты.` },
    { key: 'reopened', value: m ? String(m.reopened) : '—', label: 'Возобновлено запросов',
      about: `Запросы, которые ${per} вернулись в работу после ответа логиста («ждёт контроля» → на доработку) или после закрытия (возобновили в Битриксе). Считаются задачи, а не возвраты: задача с тремя возвратами — одна. Обычный путь «новая → выполняется → ждёт контроля → закрыта» сюда не входит. Частый случай — менеджер принял ответ и возобновил задачу, чтобы продолжить переписку.` },
    { key: 'take', value: m ? workSpan(m.takeHours) : '—', label: 'Скорость взятия', n: m?.takeN ? by(m.takeN) : undefined,
      about: `Медиана времени от постановки запроса до начала выполнения (логист нажал «начать» / взял в работу). Рабочие часы: будни 9–18 МСК. Только запросы, поставленные ${per}.` },
    { key: 'answer', value: m ? workSpan(m.answerHours) : '—', label: 'Скорость ответа', n: m?.answerN ? by(m.answerN) : undefined,
      about: `Медиана времени от постановки до первого ответа-результата логиста (задача ушла менеджеру на контроль). Рабочие часы, только запросы, поставленные ${per}.` },
    { key: 'done', value: m ? workSpan(m.doneHours) : '—', label: 'Скорость выполнения', n: m?.doneN ? by(m.doneN) : undefined,
      about: `Медиана времени от постановки до закрытия запроса (менеджер принял ответ). Рабочие часы, только запросы, закрытые ${per}.` },
    { key: 'sales', value: m ? (m.salesSum == null ? '—' : money(m.salesSum)) : '—', label: 'Сумма продаж',
      n: m?.salesDeals ? `${plural(m.salesDeals, 'сделка', 'сделки', 'сделок')}` : undefined,
      about: `Сумма сделок по запросам, проданных ${per} (сумма сделки из аналитики; сделка с несколькими запросами — один раз).` },
  ];
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
    <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} aria-controls="logist-metric-tiles"
      className="flex min-h-11 min-w-0 items-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 text-left text-sm text-[var(--color-text)] md:hidden">
      <span className="shrink-0 font-medium">Показатели</span>
      <span className="min-w-0 flex-1 truncate text-[12.5px] text-[var(--color-text-secondary)]">
        {short ? `за ${short}` : ''}{m ? ` · поступило ${m.created}` : ''}
      </span>
      <ChevronDown size={16} className={`shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
    </button>
    <div id="logist-metric-tiles" className={`${open ? 'grid' : 'hidden'} min-w-0 grid-cols-3 gap-1.5 sm:gap-2 md:grid lg:grid-cols-6`} aria-label={`Показатели по запросам ${per}`}>
      {tiles.map(t => (
        <Popover key={t.key} align="start" className="w-72 p-3 text-[12.5px] leading-snug text-[var(--color-text)]"
          trigger={(
            <button type="button" className="flex min-h-11 min-w-0 flex-col items-start rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-2 py-1.5 text-left hover:border-[var(--color-border-focus)] sm:px-3 sm:py-2"
              aria-label={`${t.label}: ${t.value}. Как считается`}>
              <span className="max-w-full truncate text-[15px] font-semibold tabular-nums text-[var(--color-text)] sm:text-lg">{t.value}</span>
              <span className="flex min-w-0 max-w-full items-start gap-1 text-[11px] leading-tight text-[var(--color-text-secondary)] sm:text-[11.5px]">
                <span className="line-clamp-2 min-w-0 break-words hyphens-auto" lang="ru">{t.label}</span>
                <Info size={11} className="mt-px hidden shrink-0 opacity-60 sm:block" aria-hidden />
              </span>
              {t.n && <span className="text-[10.5px] text-[var(--color-text-muted)]">{t.n}</span>}
            </button>
          )}>
          <b className="mb-1 block font-semibold">{t.label}</b>
          {t.about}
          <span className="mt-1.5 block text-[11.5px] text-[var(--color-text-muted)]">Учитываются запросы с текущими фильтрами (логист, проект, менеджер, поиск). Колонки «Свои задачи», «Дебиторка», «Курьеры», «Коррекция» в плитки не входят.</span>
        </Popover>
      ))}
    </div>
    </div>
  );
}

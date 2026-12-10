'use client';
// Полоса показателей доски повторки для РОПа (вынесена из RepeatKanbanPage.tsx, ТЗ 08.12 «единый канбан», этап 3).
// Телефон (решение владельца 08.12: первый экран — колонка с карточками): видна одна строка «Потенциал», плитки — по ней.
import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { BoardKpi } from '../../engine/board';
import type { ColumnGroup } from '../../engine/config';
import { moneyShort, rub } from './format';

/** Показатели канбана для РОПа — снимок текущей доски (аудит Fable 20.10). Исторические
 *  (скорость взятия из пула, конверсия пул → продано за 90 дн.) — в BACKLOG. */
/** Проработанность (владелец 21.10). Проработан = РОП поставил задачу в проекте «Повторные
 *  продажи» (сделки роботов/менеджеров без задачи не в счёт — первая версия давала 78 % «ни за
 *  что»). Знаменатель — они плюс заказчики с открытым окном без сделки: каждая поставленная задача
 *  двигает кольцо; 100 % — ни один «горячий» заказчик не висит без задачи. */
export function WorkedRing({ k }: { k: BoardKpi }) {
  const worked = k.workedByTask;
  const total = worked + k.hot;
  const share = total ? worked / total : 0;
  const r = 14, c = 2 * Math.PI * r;
  return (
    <span className="inline-flex shrink-0 items-center"
      title={`Проработано ${rub.format(worked)} из ${rub.format(total)}: по ${worked} заказчикам поставлена задача (в дозвоне, воронке или на разборе), у ${k.hot} окно открыто, а сделки и задачи нет. Сделки без задачи (${k.noTaskInWork}) не в счёт. 100% — ни один заказчик с открытым окном не висит без задачи.`}>
      <svg width="36" height="36" viewBox="0 0 36 36" aria-label={`Проработано ${Math.round(share * 100)}%`}>
        <circle cx="18" cy="18" r={r} fill="none" stroke="rgba(255,255,255,0.25)" strokeWidth="4" />
        <circle cx="18" cy="18" r={r} fill="none" stroke="#ffffff" strokeWidth="4" strokeLinecap="round"
          strokeDasharray={`${c * share} ${c}`} transform="rotate(-90 18 18)" />
        <text x="18" y="21.5" textAnchor="middle" fill="#ffffff" fontSize="9.5" fontWeight="700">{Math.round(share * 100)}%</text>
      </svg>
    </span>
  );
}

export function KpiStrip({ k, activeTask, onTask, onJump, scopeNote }: {
  k: BoardKpi; activeTask: string | null;
  /** Подпись «по кому посчитано» (период доски, собрание 10.12): цифры шапки — только по заказчикам периода. */
  scopeNote?: string | null;
  /** Клик по плитке задач — фильтр этого состояния + сортировка «по задачам» (владелец 20.10). */
  onTask: (tb: 'control' | 'none' | 'overdue') => void;
  /** Клик по плитке группы — перемотка доски к ней. */
  onJump: (g: ColumnGroup) => void;
}) {
  const [phoneOpen, setPhoneOpen] = useState(false);
  // Одна плитка — одна цифра крупно + подпись мелко (владелец 20.10: «показатели с
  // диапазонами — хуета»: «414 · 36,8 млн» читалось как диапазон).
  const pctOf = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');
  const tiles: { label: string; value: string; sub?: string; hint: string; tone?: 'neg' | 'warn'; task?: 'control' | 'none' | 'overdue'; jump?: ColumnGroup }[] = [
    { label: 'В пуле', jump: 'pool', value: rub.format(k.pool), sub: 'заказчиков', hint: 'Без открытой повторной сделки — кого можно брать в работу' },
    { label: 'В дозвоне', jump: 'touch', value: rub.format(k.inWork), sub: `на ${moneyShort(k.inWorkPotential)}`, hint: 'Взяты в работу и в попытках связаться' },
    { label: 'Дозвон', jump: 'touch', value: pctOf(k.reached, k.inWork), sub: `${rub.format(k.reached)} из ${rub.format(k.inWork)}`, hint: 'Среди тех, кто в дозвоне: был разговор дольше 20 с или ручной контакт' },
    { label: 'В воронке', jump: 'stage', value: rub.format(k.funnel), sub: `на ${moneyShort(k.funnelSum)}`, hint: 'Повторные сделки в работе и их сумма' },
    { label: 'Просрочено', task: 'overdue', value: rub.format(k.tasksOverdue), sub: 'задач', hint: 'Открытые задачи проекта «Повторные продажи» с прошедшим сроком', tone: k.tasksOverdue ? 'neg' : undefined },
    { label: 'Ждут приёмки', task: 'control', value: rub.format(k.tasksControl), sub: 'задач', hint: 'Менеджер сдал задачу, постановщик не принял', tone: k.tasksControl ? 'warn' : undefined },
    { label: 'Без задачи', task: 'none', value: rub.format(k.noTaskInWork), sub: 'сделок', hint: 'В дозвоне и воронке, по которым нет открытой задачи', tone: k.noTaskInWork ? 'warn' : undefined },
    { label: 'Отказы', jump: 'review', value: rub.format(k.review), sub: k.reviewEarly ? `${k.reviewEarly} рано закрыты` : 'на проверке', hint: 'Ждут решения РОПа; «до 3 попыток» — закрыты, не дозвонившись и не сделав трёх попыток', tone: k.reviewEarly ? 'neg' : undefined },
  ];
  // Компактно (владелец 22.10: «на экране ноута потенциал и прочие показатели занимают слишком дохуя
  // места», «в 1 строчку без лишних подписей, допинфа по наведению»): синяя плитка — одна строка,
  // плитки — подпись и цифра, пояснение — в title; от 1440 px всё в один ряд ~48 px (было ~190).
  return (
    <div className="flex min-w-0 flex-col gap-1">
    <div className="flex min-w-0 flex-col gap-2 lg:flex-row lg:items-stretch">
      {/* Главная цифра — сколько денег лежит в пуле, если вернуть заказчиков. */}
      {/* Одна строка (владелец 22.10: «потенциал и кольцо в 1 строчку без лишних подписей, допинфа по
          наведению»): «в пуле» и «под риском» — в подсказке; клик — к пулу. Потенциал ВСЕЙ базы, кроме
          брака, — не тает от работы (владелец 20.10). */}
      <div className="flex min-w-0 items-stretch gap-1.5 lg:w-[250px] lg:shrink-0">
      <button type="button" onClick={() => onJump('pool')}
        title={`Потенциал за год, если работать с повторкой: ${moneyShort(k.totalPotential)} — сумма потенциалов всех заказчиков, кроме брака (средняя годовая выручка вернувшихся таких же заказчиков).\nВ пуле, не тронуто: ${moneyShort(k.poolPotential)}.\nПод риском: ${moneyShort(k.hotPotential)} — у ${rub.format(k.hot)} заказчиков открыто окно повторной продажи (отгрузка ≤ 22 дней назад, сделки нет), у ${rub.format(k.hotClosing)} закрывается в ближайшие 3 дня.\nНажмите — перейти к пулу.`}
        className="brand-chevrons flex min-h-11 min-w-0 flex-1 items-center justify-between gap-2 rounded-xl bg-[var(--color-accent)] px-3 py-1 text-left text-[var(--color-text-inverse)] hover:opacity-95">
        <span className="flex min-w-0 items-baseline gap-1.5 whitespace-nowrap">
          <span className="text-[12px] opacity-85">Потенциал</span>
          <span className="text-[19px] font-bold tabular-nums">{moneyShort(k.totalPotential)}</span>
        </span>
        <WorkedRing k={k} />
      </button>
      {/* Телефон: плитки свёрнуты (решение владельца 08.12 — первый экран — карточки), раскрываются этой кнопкой. */}
      <button type="button" onClick={() => setPhoneOpen(v => !v)} aria-expanded={phoneOpen} aria-label={phoneOpen ? 'Свернуть показатели' : 'Показатели доски'}
        className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] text-[var(--color-text-secondary)] sm:hidden">
        <ChevronDown size={16} className={`transition-transform ${phoneOpen ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      </div>
      {/* Восемь в ряд — от 1440 px; уже — два ряда по четыре (на 1280 плитка выходила бы ~72 px). */}
      <div className={`${phoneOpen ? 'grid' : 'hidden'} min-w-0 flex-1 auto-rows-fr grid-cols-2 gap-1.5 sm:grid sm:grid-cols-4 min-[90rem]:grid-cols-8`}>
        {tiles.map(t => (
          // Жёсткая сетка из трёх строк — цифры всех плиток на одной линии (правка 20.10: «все цифры
          // прыгают»). Подпись и пояснение — в одну строку с многоточием, полный текст в title.
          <button type="button" key={t.label} title={`${t.label}: ${t.hint}${t.sub ? `\n${t.sub}` : ''}\n${t.task ? (activeTask === t.task ? 'Нажмите, чтобы снять фильтр' : 'Нажмите — показать только их') : 'Нажмите — перейти к колонкам'}`}
            onClick={() => (t.task ? onTask(t.task) : t.jump && onJump(t.jump))}
            className={`grid min-w-0 grid-rows-[14px_22px] content-center items-center justify-items-center rounded-xl border px-1.5 py-1 text-center transition-colors hover:bg-[var(--color-bg-hover)] ${t.task && activeTask === t.task ? 'border-[var(--color-accent)] ring-2 ring-[var(--color-accent)]' : 'border-[var(--color-border)] bg-[var(--color-bg-surface)]'}`}>
            <div className="w-full truncate text-[11px] font-medium leading-[14px] text-[var(--color-text-muted)]">{t.label}</div>
            <div className="text-[18px] font-bold leading-[22px] tabular-nums" style={t.tone === 'neg' ? { color: 'var(--color-negative)' } : t.tone === 'warn' ? { color: '#b45f06' } : undefined}>{t.value}</div>
          </button>
        ))}
      </div>
    </div>
    {scopeNote && <p className="min-w-0 text-[11.5px] leading-snug text-[var(--color-text-muted)]">{scopeNote}</p>}
    </div>
  );
}

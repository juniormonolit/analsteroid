'use client';
// Карточка задачи Задачника — одна на доску, неделю и «Сегодня». Корпус — общий components/kanban/KanbanCard (ТЗ 08.12
// «единый канбан», этап 2): полоса-сигнал, точка «новое», галочка «Выбрать», меню «⋯»; здесь — только содержимое.
// Строки по важности (правка владельца 24.11 «не видно инфы»): ФИО менеджера целиком + тип → тема/сделка (сумма справа) →
// цифры / стадия и «дело на» → заметка → «Ведёт: роль Фамилия И.», срок, сессия, «новое». Переносы вместо многоточия;
// обрезается только длинное название сделки.
import { AlertTriangle, CalendarClock, CloudOff, Handshake, Target } from 'lucide-react';
import { KanbanCard } from '@/components/kanban/KanbanCard';
import type { MenuItem } from '@/components/kanban/ColumnHeader';
import { CardNoteLine, FreshChip, NextActivityChip } from '@/components/kanban/CardChips';
import { money } from '@/features/big-deals-kanban/ui/format';
import { TASKER_ROP_TOPIC_ID, TASKER_VERDICT_LABELS, type TaskerTask } from '../../types';
import { taskKindLabel, VERDICT_CLS, cleanName, executorOf, fmtD, fmtDT, fmtValue, isLongPostponed, isOverdue, postponeLabel, shortName } from './format';

/** Сумма задачи по сделке: сделка «сейчас», иначе — при постановке. null — не сделка / суммы нет. */
export function taskAmount(t: TaskerTask): number | null {
  if (t.kind !== 'deal') return null;
  const a = t.dealLive?.amount ?? t.deal?.amount ?? null;
  return a && a > 0 ? a : null;
}

/** Первая строка «что сделать» без BB-кодов — заголовок карточки «Задачи РОПу». */
const ropFirstLine = (body: string) => body.replace(/\[\/?[A-Z]+(=[^\]]*)?\]/gi, '').split('\n').map(x => x.trim()).find(Boolean) ?? 'Задача РОПу';

const KIND_CLS = (kind: TaskerTask['kind']) => (kind === 'theory' ? 'bg-[var(--color-warning)]/15 text-[var(--color-warning)]'
  : kind === 'deal' ? 'bg-[var(--color-positive)]/15 text-[var(--color-positive)]'
  : kind === 'rop' ? 'bg-[var(--color-text)]/10 text-[var(--color-text)]' : 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]');

/** «5 ч» / «2 дн.» — сколько прошло с момента (меньше часа — «< 1 ч»). */
export function waitingFor(sinceIso: string, now = Date.now()): string {
  const h = Math.max(0, Math.floor((now - Date.parse(sinceIso)) / 3_600_000));
  if (h < 1) return '< 1 ч';
  if (h < 24) return `${h} ч`;
  return `${Math.floor(h / 24)} дн.`;
}

const short = (s: string, n = 28) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Стадия сделки задачи чипом: сейчас (иначе при постановке); сменилась — «было → сейчас», обрезано, полностью — в title. */
function DealStageChip({ t }: { t: TaskerTask }) {
  const deal = t.deal ?? null;
  // Сейчас — sa.deals; БД недоступна — снимок «на проверке», если он есть.
  const now = t.dealLive?.stage ?? t.dealResult?.stage ?? null;
  const then = deal?.stage ?? null;
  const closed = t.dealLive?.closed ?? (deal?.stageType === 'sold' || deal?.stageType === 'shipped' ? 'won' : deal?.stageType === 'lost' ? 'lost' : null);
  const cls = closed === 'lost' ? 'bg-[var(--color-negative-soft)] text-[var(--color-negative)]'
    : closed === 'won' ? 'bg-[var(--color-positive)]/15 text-[var(--color-positive)]'
    : 'bg-[var(--color-bg-hover)] text-[var(--color-text)]';
  if (!now && !then) return null;
  const changed = !!(now && then && now !== then);
  const title = now
    ? (changed ? `Стадия сделки: при постановке «${then}» → сейчас «${now}»` : `Стадия сделки сейчас: «${now}»`)
    : `Стадия сделки при постановке: «${then}»${deal?.daysInStage != null ? `, ${deal.daysInStage} дн. в стадии` : ''}`;
  return (
    <span className={`inline-flex min-w-0 max-w-full items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium ${cls}`} title={title}>
      <Handshake size={11} className="shrink-0 opacity-70" aria-hidden />
      <span className="min-w-0 truncate">
        {changed ? <><span className="opacity-60">{short(then!, 18)} → </span>{short(now!)}</> : short(now ?? then!)}
      </span>
    </span>
  );
}

export function TaskCard({ task: t, onOpen, draggable, dragging, onDragStart, onDragEnd, compact, selected = null, onSelect, menu, onReview }: {
  task: TaskerTask;
  onOpen: (t: TaskerTask) => void;
  draggable?: boolean;
  dragging?: boolean;
  onDragStart?: (t: TaskerTask) => void;
  onDragEnd?: () => void;
  /** Короче — для ячеек недели. */
  compact?: boolean;
  /** Режим «Выбрать»: null — выключен. */
  selected?: boolean | null;
  onSelect?: () => void;
  /** Меню «⋯» карточки (доска). */
  menu?: MenuItem[];
  /** Приёмка прямо с карточки (отзыв Попова 21.12): тому, кто может принять сданную задачу. */
  onReview?: (t: TaskerTask, action: 'accept' | 'return') => void;
}) {
  const overdue = isOverdue(t);
  const { kind, doneNote } = t;
  const myReview = !!onReview && !compact && t.status === 'review' && !!t.canReview;
  // Кто ведёт — то же поле и та же роль, что в карточке задачи (executorOf; аудит 23.11, раунд 2).
  const executor = executorOf(t);
  // Задача по сделке (289): вместо темы — сделка, вместо «было → цель» — стадия (сейчас, иначе при постановке) и «дело на».
  const deal = kind === 'deal' ? t.deal ?? null : null;
  const live = kind === 'deal' ? t.dealLive ?? null : null;
  const amount = taskAmount(t);
  const fresh = t.fresh?.kinds.length ? t.fresh : null;
  // «Сейчас» (снимок, посчитанный сервером) или итог замера — с цветом направления относительно «было».
  const now = t.measuredValue != null ? { label: 'замер', value: t.measuredValue }
    : t.current?.value != null ? { label: 'сейчас', value: t.current.value } : null;
  const tone = (v: number) => {
    const b = t.snapshot.value;
    if (b == null || v === b) return 'text-[var(--color-text-muted)]';
    return (v > b) === t.higherIsBetter ? 'text-[var(--color-positive)]' : 'text-[var(--color-negative)]';
  };
  const kindChip = kind && <span className={`shrink-0 rounded px-1.5 py-px text-[11px] font-medium ${KIND_CLS(kind)}`}>{taskKindLabel(t)}</span>;
  return (
    <KanbanCard id={t.id} onOpen={() => onOpen(t)} compact={compact}
      titleAttr={`№ ${t.id} · ${t.title}`}
      title={cleanName(t.manager.name)}
      badge={<>
        {t.syncState === 'failed' && <CloudOff size={14} className="mt-0.5 shrink-0 text-[var(--color-negative)]" aria-label="Не ушла в Битрикс" />}
        {t.syncState === 'pending' && <CloudOff size={14} className="mt-0.5 shrink-0 text-[var(--color-text-muted)]" aria-label="Отправляется в Битрикс" />}
        {!compact && kindChip && <span className="mt-0.5">{kindChip}</span>}
      </>}
      signal={overdue || t.noReport ? 'negative' : t.status === 'review' ? 'accent' : t.returnedAt ? 'warning' : null}
      fresh={!!fresh}
      selected={selected} onSelect={onSelect}
      draggable={draggable} dragging={dragging} onDragStart={() => onDragStart?.(t)} onDragEnd={onDragEnd}
      menu={menu}
      after={myReview ? (
        // Отзыв Попова 21.12: «не видно выполненных задач РОПом» — задача была сдана и ждала ЕГО приёмки, а карточка
        // говорила только «ждёт контроля». Теперь — явно и с кнопками (тот же диалог, что в «⋯» и в окне задачи).
        <div className="-mt-1 flex min-w-0 flex-wrap items-center gap-1.5 rounded-b-lg border border-t-0 border-[var(--color-accent)]/40 bg-[var(--color-accent-soft)] px-2.5 pb-2 pt-2.5 text-xs">
          <span className="min-w-0 flex-1 basis-full font-medium text-[var(--color-accent)]">Выполнено исполнителем — проверьте</span>
          <button type="button" onClick={() => onReview!(t, 'accept')}
            className="inline-flex min-h-11 items-center rounded-md bg-[var(--color-accent)] px-3 font-medium text-[var(--color-text-inverse)] sm:min-h-8">Принять работу</button>
          <button type="button" onClick={() => onReview!(t, 'return')}
            className="inline-flex min-h-11 items-center rounded-md border border-[var(--color-border)] bg-[var(--color-bg)] px-3 text-[var(--color-text)] hover:bg-[var(--color-bg-hover)] sm:min-h-8">На доработку</button>
        </div>
      ) : null}>
      {/* Неделя: бейдж типа — отдельной строкой, чтобы ФИО занимало всю ширину узкой колонки. */}
      {kind && compact && <span className="self-start">{kindChip}</span>}
      {/* Тема — с переносом; название сделки — до 2 строк (длиннее — многоточие + title), сумма справа. */}
      {kind === 'deal' ? (
        <div className="flex min-w-0 items-start justify-between gap-2">
          <span className="line-clamp-2 min-w-0 break-words text-[13px] leading-snug text-[var(--color-text)]" title={deal?.title ?? undefined}>
            {deal?.title ? `«${deal.title}»` : `Сделка #${t.dealId ?? '?'}`}
          </span>
          {amount != null && <span className="shrink-0 whitespace-nowrap text-sm font-bold tabular-nums text-[var(--color-text)]" title={live?.amount != null ? 'Сумма сделки сейчас' : 'Сумма сделки при постановке'}>{money(amount)}</span>}
        </div>
      ) : kind === 'rop' ? (
        // «Задача РОПу» (331): вместо темы — что сделать (первая строка), показатель — ниже, если выбран.
        <span className="line-clamp-2 min-w-0 break-words text-[13px] leading-snug text-[var(--color-text)]" title={t.body}>{ropFirstLine(t.body)}</span>
      ) : (
        <span className="min-w-0 break-words text-[13px] leading-snug text-[var(--color-text)]">{t.metricLabel}</span>
      )}
      {/* Сделка: стадия — чипом в нижнем ряду рядом с вердиктом (собрание 10.12, п.4); здесь — «дело на». */}
      {!compact && kind === 'deal' && live?.nextActivity && (
        <div className="flex min-w-0 items-center gap-1"><NextActivityChip deal={live} /></div>
      )}
      {!compact && kind === 'rop' && t.metricId !== TASKER_ROP_TOPIC_ID && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums text-[var(--color-text)]" title="Показатель отдела при постановке">
          <Target size={12} className="shrink-0 text-[var(--color-text-muted)]" aria-hidden />
          <span className="min-w-0 break-words">{t.metricLabel}{t.snapshot.value != null && <> <span className="text-[var(--color-text-muted)]">· отдел {t.snapshot.deptName ?? ''}</span> {fmtValue(t.snapshot.value, t.format)}</>}</span>
        </div>
      )}
      {!compact && kind !== 'deal' && kind !== 'rop' && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums text-[var(--color-text)]" title="Значение при постановке → цель">
          <Target size={12} className="shrink-0 text-[var(--color-text-muted)]" aria-hidden />
          <span><span className="text-[var(--color-text-muted)]">было</span> {fmtValue(t.snapshot.value, t.format)}</span>
          <span aria-hidden className="text-[var(--color-text-muted)]">→</span>
          <span><span className="text-[var(--color-text-muted)]">цель</span> <b className="font-semibold">{fmtValue(t.target, t.format)}</b></span>
          {now && <span className={tone(now.value)}>· {now.label} {fmtValue(now.value, t.format)}</span>}
        </div>
      )}
      {t.noReport && (
        <div className="flex min-w-0 items-center gap-1 rounded bg-[var(--color-negative-soft)] px-1.5 py-1 font-medium text-[var(--color-negative)]" title={t.canReport ? 'Закрыта без отчёта «Что сделано» — откройте карточку и допишите' : 'Закрыта без отчёта «Что сделано» — дописывает исполнитель'}>
          <AlertTriangle size={12} className="shrink-0" aria-hidden />закрыта без отчёта
        </div>
      )}
      {doneNote && !compact && (
        <div className="line-clamp-2 min-w-0 break-words rounded bg-[var(--color-bg-surface)] px-1.5 py-1 text-[var(--color-text-secondary)]" title={doneNote}>
          <span className="font-medium text-[var(--color-text)]">Сделано: </span>{doneNote}
        </div>
      )}
      {/* Заметка к карточке (как комментарий РОПа на карточке больших). */}
      {t.note && !compact && <CardNoteLine note={t.note} />}
      {/* Кто ведёт (роль словом), срок, сессия — переносом, без обрезки. */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-[var(--color-text-muted)]">
        {fresh && <FreshChip fresh={fresh} />}
        {!compact && executor && (
          <span className="min-w-0 break-words text-[var(--color-text-secondary)]">
            {kind === 'rop' ? `Поставил: ${shortName(t.creator.name)}` : null}
            {kind !== 'rop' && <>Ведёт: {executor.role === 'менеджер' ? 'сам менеджер' : `${executor.role ? `${executor.role} ` : ''}${shortName(executor.person.name)}`}</>}
          </span>
        )}
        {t.trainingMissedAt && (
          <span className="rounded bg-[var(--color-negative-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--color-negative)]" title="Тренер отметил «не был» и провёл занятие: задача не закрыта, менеджер снова в очереди тренера">не был на обучении</span>
        )}
        {t.verdict && (
          <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${VERDICT_CLS[t.verdict]}`} title={kind === 'deal' ? 'Автопроверка сделки к сроку' : undefined}>{TASKER_VERDICT_LABELS[t.verdict]}</span>
        )}
        {/* Где сделка сейчас (собрание 10.12, п.4: «видно, где сделка сейчас») — рядом с «Без движения»: стадия сейчас
            (sa.deals, одним запросом на доску), иначе при постановке; сменилась с постановки — «было → сейчас» коротко. */}
        {!compact && kind === 'deal' && <DealStageChip t={t} />}
        {/* Открытая задача по сделке с вердиктом автопроверки (баг 01.12): срок тоже виден — задача ещё не закрыта. */}
        {t.status === 'review' && (
          <span className="rounded bg-[var(--color-accent-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--color-accent)]"
            title={t.reviewSince ? `Исполнитель сдал ${fmtDT(t.reviewSince)} — ${t.canReview ? 'примите работу или верните на доработку' : 'ждёт приёмки постановщиком'}` : t.canReview ? 'Исполнитель сдал — примите работу или верните на доработку' : 'Исполнитель сдал — ждёт приёмки постановщиком'}>
            {/* Сколько висит на контроле (собрание 10.12, п.2); «вашей приёмки» — когда принимать вам (21.12). */}
            {t.canReview ? 'ждёт вашей приёмки' : 'ждёт контроля'}{t.reviewSince ? ` · ${waitingFor(t.reviewSince)}` : ''}
          </span>
        )}
        {t.status === 'review' || (t.verdict && t.status === 'result') ? null : t.status === 'measuring' ? (
          <span className="inline-flex items-center gap-1 whitespace-nowrap" title={kind === 'deal' ? 'Проверка сделки к сроку' : 'Дата автозамера'}><CalendarClock size={12} aria-hidden />{kind === 'deal' ? 'проверка' : 'замер'} {fmtD(t.controlDate)}</span>
        ) : (
          <span className={`inline-flex items-center gap-1 whitespace-nowrap ${overdue ? 'font-medium text-[var(--color-negative)]' : ''}`} title="Срок">
            {/* Задача по сделке — без красного значка (Попов 02.12 «красную стрелочку убрать»): просрочку видно цветом срока. */}
            {overdue && kind !== 'deal' && <AlertTriangle size={12} aria-hidden />}{overdue ? 'просрочена · ' : ''}срок {fmtD(t.deadline)}
          </span>
        )}
        {/* Долгий перенос срока (собрание 03.12 п.3: «это же получается две недели срок»). */}
        {isLongPostponed(t) && (t.status === 'new' || t.status === 'in_progress' || t.status === 'review') && (
          <span className="rounded bg-[var(--color-warning)]/15 px-1.5 py-0.5 text-[11px] font-medium text-[var(--color-warning)]" title={`Срок при постановке — ${t.deadlineInitial ? fmtD(t.deadlineInitial) : '?'}, сейчас — ${fmtD(t.deadline)}`}>
            {postponeLabel(t.postponedWorkDays ?? 0)}
          </span>
        )}
        {t.slotStart && !t.verdict && t.status !== 'measuring' && <span className="whitespace-nowrap" title="Слот сессии">сессия {fmtDT(t.slotStart)}</span>}
        {t.checklist.length > 0 && !compact && <span className="whitespace-nowrap" title="Заказчики в чек-листе">☑ {t.checklist.filter(c => c.done).length}/{t.checklist.length}</span>}
      </div>
    </KanbanCard>
  );
}

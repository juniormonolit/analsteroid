'use client';
// Окно задачи Задачника — практика, теория, метрики (ТЗ: «снимок → текущее значение (живое) → вердикт, чек-лист
// заказчиков, ссылка в Битрикс»). С 07.12 — на общем каркасе окна задачи больших и повторки (TaskerWindow, ТЗ
// tz/2026-12-07_unify-task-windows.md, шаг 4): широкая шторка, шапка в две строки (тема, тип, статус, вердикт, срок |
// «Исполнитель: РОП / тренер» крупно, менеджер, поставил, «Ссылки»), ряд действий сверху (Принять / На доработку,
// Сдать на проверку / Завершить — форма отчёта в Modal; «Перевести в…» — в «⋯»), слева — цифры, рекомендации, что
// сделано, чек-лист, время работы, обучения, переносы срока, кто и когда; справа — чат задачи Битрикса (его не было:
// «они же здесь будут отписываться, что сделали, какие-то ссылки», Осипов 07.12). Нижняя «Открыть в Битриксе» убрана —
// ↗ в шапке. Задача по сделке — DealTaskPanel на том же каркасе.
// «Текущее» — POST /api/tasker/snapshot за период «с постановки по сегодня» (тот же расчёт, что замер).
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckSquare, Square } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { useAppMode } from '@/lib/hooks/useAppMode';
import { useStoredDraft } from '@/lib/hooks/useStoredDraft';
import {
  isMeasuredKind, TASKER_METRIC_GROUP_LABELS, TASKER_ROP_TOPIC_ID, TASKER_VERDICT_LABELS,
  type Snapshot, type TaskerSnapshotResponse, type TaskerTask,
} from '../../types';
import { DealTaskPanel } from '../deal/DealTaskPanel';
import { BOARD_COLUMN_LABELS, VERDICT_CLS, cleanName, executorOf, executorOnly, fmtD, fmtDT, fmtValue, isOverdue, isProductTask, moveTargets, mskDay, statusLockReason, taskKindLabel, todayMsk, type MoveTarget } from './format';
import { ManagerTrainingHistory, TrainerFeedbackBlock, useTrainerFeedback } from '@/features/tasker/trainings/ui/ManagerTrainingHistory';
import { copiedTrainerFeedback } from '@/features/tasker/reportCopy';
import { TaskTestAnswers } from '@/features/tasker/tests/ui/TaskTestAnswers';
import { ManagerSummaryCard } from '../manager/ManagerSummaryCard';
import { measureWindow } from '@/features/tasker/measureWindow';
import { usePathname, useRouter } from 'next/navigation';
import { stringParam, useUrlState } from '@/lib/hooks/useUrlState';
import { TASKS_KEY, patchTask, useTaskerMetrics } from './api';
import { DeadlineHistory, PracticeOnManagerNote, ReturnedNote, ReviewActions, reviewHint } from './TaskControl';
import { TaskCard } from './TaskCard';
import { TaskNote } from './TaskNote';
import { Chip, MoreMenu, Row, TaskerChatPane, TaskerWindow, h3Cls, plainBtn, primaryBtn, secondaryBtn, useTaskerChat, type MoreItem } from './TaskerWindow';

/** Минимум символов отчёта по умолчанию; действующий — doneNoteMin из /api/tasker/metrics («Шаблоны», собрание 30.11 п.2). */
const DEFAULT_DONE_NOTE_MIN = 50;

/** Поле отчёта «Что сделано» со счётчиком до порога (кнопка неактивна, пока отчёт короче). */
function ReportField({ id, value, onChange, min }: { id: string; value: string; onChange: (v: string) => void; min: number }) {
  const len = value.trim().length;
  const ok = len >= min; // порог мягкий: короче — переспрос перед отправкой (ShortNoteConfirm)
  return (
    <>
      <textarea id={id} value={value} onChange={e => onChange(e.target.value)} rows={5} autoFocus
        placeholder="Что сделали с менеджером: какие сделки разобрали, что нашли, что поручили, когда проверите. Например: разобрали 14 сделок в «Созвонился и озвучил», 6 вывели в бронь, по 3 — нет ЛПР, поручил дозвон до пятницы…"
        className="min-h-[120px] w-full min-w-0 resize-y rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 py-2 text-base leading-snug text-[var(--color-text)] outline-none focus:border-[var(--color-accent)] sm:text-sm" />
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px]">
        <span className={`tabular-nums font-medium ${ok ? 'text-[var(--color-positive)]' : 'text-[var(--color-text-muted)]'}`} aria-live="polite">
          {len} / {min} символов{ok ? ' ✓' : ` — ещё ${min - len}`}
        </span>
        <span className="text-[var(--color-text-muted)]">Короче {min} — переспросим: задача серьёзная.</span>
      </div>
    </>
  );
}

/** Переспрос перед отправкой короткого отчёта (порог мягкий, решение владельца 01.12). */
function ShortNoteConfirm({ len, min, busy, onSend, onEdit }: { len: number; min: number; busy?: boolean; onSend: () => void; onEdit: () => void }) {
  return (
    <div role="alertdialog" aria-label="Короткий отчёт" className="flex min-w-0 flex-col gap-2 rounded-lg border border-[var(--color-warning,#d97706)]/50 bg-[var(--color-warning-soft,rgba(217,119,6,0.08))] p-3">
      <p className="text-[13px] leading-snug text-[var(--color-text)]">
        Что-то так себе отчёт, коротенький ({len} из {min} символов). Точно отправить или допишешь по-нормальному?
      </p>
      <div className="flex min-w-0 flex-wrap gap-2">
        <button type="button" autoFocus disabled={busy} onClick={onEdit}
          className="inline-flex min-h-11 items-center rounded-lg bg-[var(--color-accent)] px-4 text-sm font-semibold text-[var(--color-text-inverse)] disabled:opacity-50">Допишу</button>
        <button type="button" disabled={busy} onClick={onSend}
          className="inline-flex min-h-11 items-center rounded-lg border border-[var(--color-border)] px-4 text-sm hover:bg-[var(--color-bg-hover)] disabled:opacity-50">Отправить как есть</button>
      </div>
    </div>
  );
}

function useLiveValue(t: TaskerTask, mock: boolean) {
  const from = mskDay(t.createdAt);
  const to = todayMsk();
  // Задача по сделке (289) без метрики — «Сейчас» не считаем.
  const enabled = isMeasuredKind(t.kind) && t.status !== 'result' && from <= to;
  // Прогретое значение из ответа /tasks (фоновая задача) — показываем сразу, без запроса.
  const warm = t.current && t.current.from === from && t.current.to === to ? t.current : null;
  return useQuery<Snapshot | null>({
    queryKey: ['tasker-live', t.id, from, to, mock],
    enabled,
    staleTime: 15 * 60_000,
    ...(warm ? {
      initialData: { ...t.snapshot, value: warm.value, enoughData: warm.enoughData, denominator: warm.denominator },
      initialDataUpdatedAt: Date.parse(warm.at),
    } : {}),
    queryFn: async () => {
      if (mock) {
        const v = t.snapshot.value;
        return { ...t.snapshot, value: v == null ? null : Math.round(v * 1.08 * 10) / 10 };
      }
      const r = await fetch('/api/tasker/snapshot', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ managerIds: [t.manager.id], metricId: t.metricId, period: { from, to }, withOwnAvg: false }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return (j as TaskerSnapshotResponse)[String(t.manager.id)] ?? null;
    },
  });
}

/** ISO → значение datetime-local по МСК («2026-12-01T10:00»). */
const mskLocal = (iso: string) => new Date(Date.parse(iso) + 3 * 3600_000).toISOString().slice(0, 16);

/** «Запланировать» (собрание 30.11 п.1/п.3): время работы с менеджером → задача сама встаёт в «На сегодня»/«На завтра»,
 *  событие — в календарь исполнителя и менеджера. Только задача без сессии и без занятия тренера. */
function PlanBlock({ t, mock }: { t: TaskerTask; mock: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [val, setVal] = useState(() => (t.slotStart ? mskLocal(t.slotStart) : `${todayMsk()}T10:00`));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async (slot: { start: string } | null) => {
    setBusy(true); setErr(null);
    try {
      if (!mock) await patchTask(t.id, { slot });
      setOpen(false);
      qc.invalidateQueries({ queryKey: [TASKS_KEY] });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-label="Время работы" className="flex min-w-0 flex-col gap-2">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">Время работы с менеджером</h3>
      {!open ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className={t.slotStart ? 'text-[var(--color-text)]' : 'font-medium text-[var(--color-warning)]'}>
            {t.slotStart ? `${fmtDT(t.slotStart)} · ${t.durationMin} мин` : 'не запланировано — задача в «Новых»'}
          </span>
          <button type="button" onClick={() => setOpen(true)}
            className="inline-flex min-h-11 items-center rounded-lg border border-[var(--color-border)] px-3 text-sm hover:bg-[var(--color-bg-hover)]">
            {t.slotStart ? 'Перенести' : 'Запланировать'}
          </button>
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-[var(--color-border)] p-3">
          <label className="flex min-w-0 flex-col gap-1 text-xs font-semibold text-[var(--color-text-muted)]">
            Когда (МСК)
            <input type="datetime-local" value={val} min={`${todayMsk()}T00:00`} step={900} onChange={e => setVal(e.target.value)}
              className="min-h-11 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 text-base text-[var(--color-text)] outline-none focus:border-[var(--color-accent)] sm:text-sm" />
          </label>
          <p className="text-[11px] leading-snug text-[var(--color-text-muted)]">Встанет в календарь вам и менеджеру, менеджеру придёт сообщение бота. Занятое время Задачник не даст выбрать.</p>
          {err && <p role="alert" className="text-xs text-[var(--color-negative)]">{err}</p>}
          <div className="flex min-w-0 flex-wrap gap-2">
            <button type="button" disabled={busy || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(val)} onClick={() => save({ start: `${val}:00+03:00` })}
              className="inline-flex min-h-11 items-center rounded-lg bg-[var(--color-accent)] px-4 text-sm font-semibold text-[var(--color-text-inverse)] disabled:opacity-50">
              {busy ? 'Сохраняю…' : 'Сохранить'}
            </button>
            {t.slotStart && (
              <button type="button" disabled={busy} onClick={() => save(null)}
                className="inline-flex min-h-11 items-center rounded-lg border border-[var(--color-border)] px-3 text-sm hover:bg-[var(--color-bg-hover)]">Убрать время</button>
            )}
            <button type="button" disabled={busy} onClick={() => { setOpen(false); setErr(null); }}
              className="inline-flex min-h-11 items-center rounded-lg border border-[var(--color-border)] px-3 text-sm hover:bg-[var(--color-bg-hover)]">Отмена</button>
          </div>
        </div>
      )}
    </section>
  );
}

type TaskDrawerProps = {
  task: TaskerTask;
  mock: boolean;
  onClose: () => void;
  /** doneNote — при s='done' («Что сделано», обязательно). Promise<boolean> — принял ли сервер (форма закрывается).
   *  Ошибку сервера окно ждёт ИСКЛЮЧЕНИЕМ (reject) и показывает в своём диалоге — не тостом страницы под затемнением. */
  onStatus: (t: TaskerTask, s: MoveTarget, doneNote?: string) => void | Promise<boolean>;
  busy?: boolean;
  /** Прошлое открытие задачи смотрящим — разделитель «новое с прошлого раза» в чате (миграция 323). */
  lastSeenAt?: string | null;
  /** Может ставить задачи — пишет заметку к карточке. */
  canAssign?: boolean;
};

/** Задача по сделке — широкая карточка по образцу больших чеков (ответ менеджера, Принять/Возобновить, чат; 02.12). */
export function TaskDrawer(props: TaskDrawerProps) {
  return props.task.kind === 'deal' ? <DealTaskPanel {...props} /> : <MetricTaskDrawer {...props} />;
}

type NoteDraft = { text: string };
const EMPTY_NOTE: NoteDraft = { text: '' };
const noteEmpty = (d: NoteDraft) => !d.text.trim();

function MetricTaskDrawer({ task: t, mock, onClose, onStatus, busy, lastSeenAt = null, canAssign = false }: TaskDrawerProps) {
  const live = useLiveValue(t, mock);
  const chat = useTaskerChat(t, mock);
  // Внутри портала ссылки на Битрикс открываем в нём же (_top), иначе — новой вкладкой.
  const { isBitrixIframe } = useAppMode();
  const linkTarget = isBitrixIframe ? '_top' : '_blank';
  const overdue = isOverdue(t);
  const targets = moveTargets(t);
  const { kind, doneNote, doneAt } = t;
  // «Задача РОПу» (331): без менеджера, замера, обучений и тренера — только что сделать, цифры отдела при постановке, чат.
  const isRop = kind === 'rop';
  const ropHasMetric = isRop && t.metricId !== TASKER_ROP_TOPIC_ID;
  const canChangeStatus = targets.length > 0;
  const executor = executorOf(t);
  const lockReason = canChangeStatus ? null : statusLockReason(t);
  const hint = t.taskControl ? reviewHint(t) : null;
  // «Сейчас»: загрузка ≠ пусто. Пусто (нет данных с постановки) — явной фразой, а не вечным «…».
  const liveEmpty = !live.isLoading && !live.error && (live.data == null || live.data.value == null);
  const minNote = useTaskerMetrics(mock).data?.doneNoteMin ?? DEFAULT_DONE_NOTE_MIN;
  const [completing, setCompleting] = useState(false);
  // Черновики отчётов переживают закрытие окна и перезагрузку вкладки (ТЗ 07.12, шаг 4; раньше useState — терялись).
  const [noteDraft, setNoteDraft, clearNote] = useStoredDraft<NoteDraft>(`tasker:${t.id}:done`, EMPTY_NOTE, noteEmpty);
  const note = noteDraft.text;
  const noteLen = note.trim().length;
  // Короче порога — не блокируем, а переспрашиваем (shortAsk); пустой — нельзя.
  const [shortAsk, setShortAsk] = useState<'done' | 'report' | null>(null);
  // Закрыта без отчёта (в т.ч. в Битриксе) — отчёт дописывается здесь (PATCH только doneNote).
  const qc = useQueryClient();
  const [reporting, setReporting] = useState(false);
  const [reportDraft, setReportDraft, clearReport] = useStoredDraft<NoteDraft>(`tasker:${t.id}:report`, EMPTY_NOTE, noteEmpty);
  const reportNote = reportDraft.text;
  const [reportBusy, setReportBusy] = useState(false);
  const [reportErr, setReportErr] = useState<string | null>(null);
  const canReport = !!t.canReport && !!t.noReport;
  const submitReport = async (force = false) => {
    const len = reportNote.trim().length;
    if (!len) return;
    if (len < minNote && !force) { setShortAsk('report'); return; }
    setShortAsk(null);
    setReportBusy(true); setReportErr(null);
    try {
      if (!mock) await patchTask(t.id, { doneNote: reportNote.trim() });
      setReporting(false); clearReport();
      qc.invalidateQueries({ queryKey: [TASKS_KEY] });
    } catch (e) {
      setReportErr(e instanceof Error ? e.message : String(e));
    } finally {
      setReportBusy(false);
    }
  };
  // Ошибка сдачи/завершения — в самом диалоге (владелец 09.12: была под затемнением), диалог не закрываем.
  const [doneErr, setDoneErr] = useState<string | null>(null);
  const submitDone = async (force = false) => {
    if (!noteLen) return;
    if (noteLen < minNote && !force) { setShortAsk('done'); return; }
    setShortAsk(null); setDoneErr(null);
    try {
      const ok = await onStatus(t, 'done', note.trim());
      if (ok !== false) { setCompleting(false); clearNote(); }
    } catch (e) {
      setDoneErr(e instanceof Error ? e.message : String(e));
    }
  };
  // «Перевести в…» из «⋯» — ошибка под рядом действий окна.
  const [statusErr, setStatusErr] = useState<string | null>(null);

  // Собрание 14.12: комментарий тренера — заметным блоком; отчёт, скопированный у тренера, — пометкой;
  // прошлые задачи из «Обучений менеджера» открываются в этом же окне (?task=, «Назад» вернёт сюда).
  const feedback = useTrainerFeedback(t.manager.id, t.trainingEventId ?? null, t.id, !mock);
  const copiedFrom = doneNote ? copiedTrainerFeedback(doneNote, feedback.all) : null;
  const [, setTaskParam] = useUrlState('task', { ...stringParam(''), mode: 'push' });
  const pathname = usePathname();
  const router = useRouter();
  const openOtherTask = (id: number) => { if (pathname === '/tasker') setTaskParam(String(id)); else router.push(`/tasker?task=${id}`); };
  // Окно замера — «с … по …» под цифрами замера и цели (собрание 14.12: «замер 14.12 — за какой период?»).
  const mp = t.measurePeriod ?? measureWindow(t.createdAt, t.controlDate);

  // Ряд действий (ТЗ 07.12): приёмка — первой, затем сдача/завершение и отчёт; «Перевести в…» — в «⋯».
  const doneLabel = t.submitsForReview ? 'Сдать на проверку' : 'Завершить';
  const canDone = targets.includes('done');
  const more: MoreItem[] = targets.filter(s => s !== 'done').map(s => ({
    label: (t.status === 'done' || t.status === 'measuring') && s === 'in_progress' ? 'Вернуть в работу' : `Перевести в «${BOARD_COLUMN_LABELS[s]}»`,
    disabled: busy,
    onClick: () => { setStatusErr(null); void Promise.resolve(onStatus(t, s)).catch(e => setStatusErr(e instanceof Error ? e.message : String(e))); },
  }));
  const actions = (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {t.taskControl && <ReviewActions t={t} mock={mock} />}
        {canDone && <button type="button" className={hint ? secondaryBtn : primaryBtn} disabled={busy} onClick={() => setCompleting(true)}
          title={t.submitsForReview ? 'Написать результат — задача уйдёт постановщику на проверку' : 'Завершить с отчётом «Что сделано»'}>{doneLabel}</button>}
        {canReport && <button type="button" className={primaryBtn} onClick={() => setReporting(true)} title="Дописать отчёт «Что сделано» к закрытой задаче">Написать отчёт</button>}
        <MoreMenu items={more} />
      </div>
      {statusErr && <p role="alert" className="text-[12.5px] leading-snug text-[var(--color-negative)]">{statusErr}</p>}
      {hint && <p className="text-[12.5px] leading-snug text-[var(--color-text-secondary)]">{hint}</p>}
      {!hint && lockReason && !(t.status === 'review' && t.canReview) && <p className="text-[12px] leading-snug text-[var(--color-text-muted)]">{lockReason}</p>}
    </div>
  );

  const left = (
    <>
      <ReturnedNote t={t} />
      {!isRop && <PracticeOnManagerNote t={t} mock={mock} />}

      {t.noReport && (
        <section aria-label="Нет отчёта" className="flex min-w-0 flex-col gap-2 rounded-lg border border-[var(--color-negative)]/40 bg-[var(--color-negative-soft)] p-3">
          <p className="text-[13px] leading-snug text-[var(--color-negative)]">
            Задачу закрыли без отчёта «Что сделано» (скорее всего — прямо в Битриксе). Директор не видит, что сделано{isRop ? '' : ' с менеджером'}.
            {canReport ? ' Отчёт — кнопкой «Написать отчёт» вверху.'
              : executorOnly(t) && t.assignee ? ` Отчёт дописывает исполнитель (${cleanName(t.assignee.name)}) — напишите ему в чате задачи.` : ''}
          </p>
        </section>
      )}

      {ropHasMetric && (
        <section aria-label="Цифры отдела" className="min-w-0">
          <h3 className={`${h3Cls} mb-2`}>{t.metricLabel}</h3>
          <div className="min-w-0 divide-y divide-[var(--color-border)] text-xs">
            <Row label={`При постановке · ${t.snapshot.deptName ? `отдел ${t.snapshot.deptName}` : 'отдел'}, с ${fmtD(t.period.from)} по ${fmtD(t.period.to)}`}>{fmtValue(t.snapshot.value, t.format)}</Row>
          </div>
          <p className="mt-1 text-[11px] text-[var(--color-text-muted)]">Без замера и вердикта: цифры по менеджерам — в описании задачи Битрикса.</p>
        </section>
      )}

      {/* Снимок → текущее → вердикт */}
      {!isRop && <section aria-label="Цифры" className="min-w-0">
        <h3 className={`${h3Cls} mb-2`}>Цифры {t.higherIsBetter ? '(больше — лучше)' : '(меньше — лучше)'}</h3>
        <div className="grid min-w-0 grid-cols-3 gap-2">
          <div className="min-w-0 rounded-lg bg-[var(--color-bg-surface)] p-2 sm:p-3">
            <div className="text-xs text-[var(--color-text-muted)]">При постановке</div>
            <div className="break-words text-base font-semibold tabular-nums sm:text-lg">{fmtValue(t.snapshot.value, t.format)}</div>
            <div className="text-xs text-[var(--color-text-muted)]">с {fmtD(t.period.from)} по {fmtD(t.period.to)}</div>
          </div>
          <div className="min-w-0 rounded-lg bg-[var(--color-bg-surface)] p-2 sm:p-3">
            <div className="text-xs text-[var(--color-text-muted)]">{t.status === 'result' ? 'На замере' : 'Сейчас'}</div>
            {t.status === 'result' ? (
              <>
                <div className="break-words text-base font-semibold tabular-nums sm:text-lg">{fmtValue(t.measuredValue, t.format)}</div>
                <div className="text-xs text-[var(--color-text-muted)]">с {fmtD(mp.from)} по {fmtD(mp.to)}</div>
                {t.measuredAt && <div className="text-[11px] text-[var(--color-text-muted)]">замер {fmtD(t.measuredAt)}</div>}
              </>
            ) : live.isLoading ? (
              <>
                <div className="my-1 h-6 w-16 animate-pulse rounded bg-[var(--color-bg-hover)]" aria-label="Считаю" />
                <div className="text-xs text-[var(--color-text-muted)]">считаю…</div>
              </>
            ) : live.error ? (
              <>
                <div className="text-base font-semibold sm:text-lg">—</div>
                <button type="button" onClick={() => live.refetch()} className="text-left text-xs text-[var(--color-negative)] underline">не посчиталось · повторить</button>
              </>
            ) : liveEmpty ? (
              <>
                <div className="text-sm font-medium leading-snug text-[var(--color-text-secondary)]">пока нет данных</div>
                <div className="text-xs text-[var(--color-text-muted)]">считаем с {fmtD(t.createdAt)}</div>
              </>
            ) : (
              <>
                <div className="break-words text-base font-semibold tabular-nums sm:text-lg">{fmtValue(live.data?.value, t.format)}</div>
                <div className="text-xs text-[var(--color-text-muted)]">
                  с {fmtD(t.createdAt)} по сегодня{live.data && !live.data.enoughData ? ' · мало данных' : ''}
                </div>
              </>
            )}
          </div>
          <div className="min-w-0 rounded-lg bg-[var(--color-bg-surface)] p-2 sm:p-3">
            <div className="text-xs text-[var(--color-text-muted)]">Цель</div>
            <div className="break-words text-base font-semibold tabular-nums sm:text-lg">{fmtValue(t.target, t.format)}</div>
            <div className="text-xs text-[var(--color-text-muted)]">с {fmtD(mp.from)} по {fmtD(mp.to)}</div>
            <div className="text-[11px] text-[var(--color-text-muted)]">замер {fmtD(t.controlDate)}</div>
          </div>
        </div>
        <div className="mt-2 min-w-0 divide-y divide-[var(--color-border)] text-xs">
          <Row label={t.snapshot.deptName ? `Среднее · ${t.snapshot.deptName}` : 'Среднее отдела'}>{fmtValue(t.snapshot.deptAvg, t.format)}</Row>
          <Row label="Своё среднее за 6 мес.">{fmtValue(t.snapshot.ownAvg6m, t.format)}</Row>
          {!t.snapshot.enoughData && <Row label="Объём при постановке">мало данных{t.snapshot.denominator != null ? ` (${t.snapshot.denominator})` : ''}</Row>}
        </div>
      </section>}

      {t.body.trim() && (
        <section aria-label="Рекомендации" className="min-w-0">
          <h3 className={`${h3Cls} mb-2`}>{isRop ? 'Что сделать' : 'Рекомендации'}</h3>
          <p className="whitespace-pre-line break-words rounded-lg bg-[var(--color-bg-surface)] p-3 text-[var(--color-text)]">{t.body}</p>
        </section>
      )}

      {/* Резюме по менеджеру (14.12, п.6 (b)): рядом с «Рекомендациями» — что проседает, тренер, тесты, задачи.
          Менеджеру сервер его не отдаёт (403) — карточка молчит. */}
      {!isRop && <ManagerSummaryCard managerId={t.manager.id} managerName={t.manager.name} deptName={t.snapshot.deptName}
        canAssign={canAssign} collapsible enabled={!mock} />}

      {!isRop && feedback.focus && (
        <section aria-label="Комментарий тренера" className="min-w-0">
          <TrainerFeedbackBlock text={feedback.focus.text} trainer={feedback.focus.trainer} at={feedback.focus.at} />
        </section>
      )}

      {doneNote && (
        <section aria-label="Что сделано" className="min-w-0">
          <h3 className={`${h3Cls} mb-2 flex min-w-0 flex-wrap items-center gap-1.5`}>
            Что сделано{doneAt ? ` · ${fmtDT(doneAt)}` : ''}
            {copiedFrom && (
              <span className="rounded px-1.5 py-0.5 text-[11px] font-semibold normal-case tracking-normal bg-[var(--color-negative-soft)] text-[var(--color-negative)]"
                title={`Отчёт почти слово в слово совпадает с комментарием тренера: «${copiedFrom.slice(0, 200)}»`}>
                отчёт = копия комментария тренера
              </span>
            )}
          </h3>
          <p className="whitespace-pre-line break-words rounded-lg bg-[var(--color-bg-surface)] p-3 text-[var(--color-text)]">{doneNote}</p>
        </section>
      )}

      {t.checklist.length > 0 && (
        <section aria-label="Заказчики" className="min-w-0">
          <h3 className={`${h3Cls} mb-2`}>Заказчики из повторки · {t.checklist.filter(c => c.done).length}/{t.checklist.length}</h3>
          <ul className="flex min-w-0 flex-col gap-1">
            {t.checklist.map(c => (
              <li key={c.clientKey} className="flex min-w-0 items-center gap-2">
                {c.done ? <CheckSquare size={16} className="shrink-0 text-[var(--color-positive)]" aria-label="Сделано" /> : <Square size={16} className="shrink-0 text-[var(--color-text-muted)]" aria-label="Не сделано" />}
                {c.crmUrl ? (
                  <a href={c.crmUrl} target={linkTarget} rel="noreferrer" className={`min-w-0 truncate underline-offset-2 hover:underline ${c.done ? 'text-[var(--color-text-muted)] line-through' : 'text-[var(--color-accent)]'}`}>{c.title}</a>
                ) : (
                  <span className={`min-w-0 truncate ${c.done ? 'text-[var(--color-text-muted)] line-through' : ''}`}>{c.title}</span>
                )}
              </li>
            ))}
          </ul>
          <p className="mt-1 text-xs text-[var(--color-text-muted)]">Отмечает менеджер в чек-листе задачи Битрикса.</p>
        </section>
      )}

      {!isRop && t.canChangeStatus && !t.sessionId && !t.trainingEventId && (t.status === 'new' || t.status === 'in_progress') && t.bitrixTaskId != null && (
        <PlanBlock key={`${t.id}|${t.slotStart ?? ''}`} t={t} mock={mock} />
      )}

      {/* «Теория»: ответы по тесту занятия этой задачи (собрание 14.12) — сколько верно и где ошибки. Нет теста — блока нет. */}
      {!mock && kind === 'theory' && t.trainingEventId != null && (
        <TaskTestAnswers managerId={t.manager.id} trainingEventId={t.trainingEventId} headClass={`${h3Cls} mb-2`} />
      )}

      {/* Обучения менеджера (сессия D): на что, зачем, кто отправил, был ли, что изменилось. */}
      {!mock && !isRop && (
        <section aria-label="Обучения менеджера" className="min-w-0">
          <h3 className={`${h3Cls} mb-2`}>Обучения менеджера</h3>
          <ManagerTrainingHistory managerId={t.manager.id} compact focusEventId={t.trainingEventId} focusTaskId={t.id}
            onOpenTask={openOtherTask} hideFocusFeedback={!!feedback.focus} />
        </section>
      )}

      <DeadlineHistory t={t} mock={mock} />

      <section aria-label="Кто и когда" className="min-w-0 divide-y divide-[var(--color-border)] text-xs">
        {/* «Задача по товару» (17.12): исполнитель — РОП, логист или директор; по вкладке видно, кто. */}
        <Row label={!isRop ? 'Менеджер' : !isProductTask(t) ? 'РОП' : t.group === 'logistics' ? 'Логист' : 'Исполнитель'}>{cleanName(t.manager.name)}</Row>
        {/* Тот же исполнитель и та же роль, что на карточке доски (executorOf). */}
        {executor && !isRop && (
          <Row label={executor.role ? `Ведёт · ${executor.role}` : 'Ведёт'}>
            {executor.role === 'менеджер' ? `${cleanName(executor.person.name)} (сам)` : cleanName(executor.person.name)}
          </Row>
        )}
        {t.rop && executor?.role !== 'РОП' && <Row label="РОП">{cleanName(t.rop.name)}</Row>}
        {t.director && <Row label="Наблюдатель">{cleanName(t.director.name)}</Row>}
        <Row label="Поставил">{cleanName(t.creator.name)}</Row>
        <Row label="Срок"><span className={overdue ? 'font-medium text-[var(--color-negative)]' : ''}>{fmtDT(t.deadline)}</span></Row>
        {t.slotStart && <Row label="Сессия">{fmtDT(t.slotStart)} · {t.durationMin} мин</Row>}
        {isMeasuredKind(kind) && <Row label="Контрольная дата">{fmtD(t.controlDate)}</Row>}
        {t.taskControl && <Row label="Контроль">сдача → приёмка постановщиком</Row>}
      </section>
    </>
  );

  const chip = 'border border-[var(--color-border)] text-[var(--color-text)]';
  const neg = 'bg-[var(--color-negative-soft)] text-[var(--color-negative)]';
  return (
    <>
      <TaskerWindow t={t} onClose={onClose} blockEsc={completing || reporting}
        panelTitle={isRop ? `${taskKindLabel(t)} · ${cleanName(t.manager.name)}` : `${t.metricLabel} · ${cleanName(t.manager.name)}`}
        stripLabel={kind ? taskKindLabel(t) : 'Задача'}
        lead={<span className="min-w-0 break-words text-[15px] font-semibold" title="Тема задачи">{isRop ? t.title.replace(/^Задача (РОПу|по товару): /, '') : t.metricLabel}</span>}
        chips={<>
          {kind && <Chip cls={chip}>{taskKindLabel(t)}</Chip>}
          {!isRop && <Chip cls="text-[var(--color-text-muted)]">{TASKER_METRIC_GROUP_LABELS[t.metricGroup]}</Chip>}
          {t.noReport && <Chip cls={neg}>закрыта без отчёта</Chip>}
          {t.trainingMissedAt && <Chip cls={neg} title="Задача не закрыта: менеджер снова в очереди тренера на следующее занятие">не был на обучении</Chip>}
          {t.verdict && <Chip cls={VERDICT_CLS[t.verdict]}>{TASKER_VERDICT_LABELS[t.verdict]}</Chip>}
        </>}
        people={<>
          {!isRop && executor?.person.id !== t.manager.id && <span className="min-w-0 truncate">Менеджер: <b className="font-medium text-[var(--color-text)]">{cleanName(t.manager.name)}</b></span>}
          {!isRop && t.rop && executor?.role !== 'РОП' && <span className="min-w-0 truncate">РОП: {cleanName(t.rop.name)}</span>}
          <span className="min-w-0 truncate">Поставил: {cleanName(t.creator.name)}</span>
        </>}
        actions={actions}
        aside={<TaskCard task={t} onOpen={() => {}} />}
        left={<>{left}<TaskNote t={t} canEdit={canAssign} mock={mock} /></>}
        chat={<TaskerChatPane t={t} mock={mock} chat={chat} lastSeenAt={lastSeenAt} emphasizeId={executor ? String(executor.person.id) : undefined} emphasizeLabel="ответ исполнителя" />} />

      {/* Завершение / сдача с отчётом «Что сделано» (собрание 23.11; порог — «Шаблоны», 30.11 п.2): текст уходит комментарием в Битрикс. */}
      <Modal open={completing} onOpenChange={o => { if (!o && !busy) { setCompleting(false); setShortAsk(null); setDoneErr(null); } }} title={`${doneLabel} · ${t.metricLabel}`} desktopWidth="sm:max-w-xl">
        <div className="flex min-w-0 flex-col gap-2 text-[13px]">
          <label htmlFor={`done-note-${t.id}`} className="text-xs font-semibold text-[var(--color-text-muted)]">{t.submitsForReview ? 'Результат — что сделано' : 'Что сделано'}</label>
          <ReportField id={`done-note-${t.id}`} value={note} onChange={v => { setNoteDraft({ text: v }); if (shortAsk === 'done') setShortAsk(null); }} min={minNote} />
          {shortAsk === 'done' && <ShortNoteConfirm len={noteLen} min={minNote} busy={busy} onSend={() => submitDone(true)} onEdit={() => setShortAsk(null)} />}
          <p className="text-[11px] leading-snug text-[var(--color-text-muted)]">
            {t.taskControl || t.submitsForReview
              ? `Уйдёт комментарием в задачу Битрикса. Задача перейдёт в «Ждёт контроля»: закрывает её РОП/постановщик (${cleanName(t.creator.name)}) — примет или вернёт на доработку.`
              : `Уйдёт комментарием в задачу Битрикса и будет видно директору. После завершения — автозамер ${fmtD(t.controlDate)}; ошибочно завершили — «Вернуть в работу» в «⋯», пока нет итога.`}
          </p>
          {doneErr && <p role="alert" className="text-[13px] leading-snug text-[var(--color-negative)]">{doneErr}</p>}
          <div className="flex min-w-0 flex-wrap justify-end gap-2">
            <button type="button" disabled={busy} onClick={() => { setCompleting(false); setShortAsk(null); setDoneErr(null); }} className={plainBtn}>Отмена</button>
            <button type="button" disabled={busy || !noteLen || shortAsk === 'done'} onClick={() => submitDone()} className={primaryBtn}>
              {busy ? (t.submitsForReview ? 'Сдаю…' : 'Завершаю…') : doneLabel}
            </button>
          </div>
        </div>
      </Modal>

      <Modal open={reporting} onOpenChange={o => { if (!o && !reportBusy) { setReporting(false); setShortAsk(null); } }} title={`Отчёт «Что сделано» · ${t.metricLabel}`} desktopWidth="sm:max-w-xl">
        <div className="flex min-w-0 flex-col gap-2 text-[13px]">
          <label htmlFor={`report-${t.id}`} className="text-xs font-semibold text-[var(--color-text-muted)]">Что сделано</label>
          <ReportField id={`report-${t.id}`} value={reportNote} onChange={v => { setReportDraft({ text: v }); if (shortAsk === 'report') setShortAsk(null); }} min={minNote} />
          {shortAsk === 'report' && <ShortNoteConfirm len={reportNote.trim().length} min={minNote} busy={reportBusy} onSend={() => submitReport(true)} onEdit={() => setShortAsk(null)} />}
          {reportErr && <p role="alert" className="text-xs text-[var(--color-negative)]">{reportErr}</p>}
          <div className="flex min-w-0 flex-wrap justify-end gap-2">
            <button type="button" disabled={reportBusy} onClick={() => { setReporting(false); setShortAsk(null); }} className={plainBtn}>Отмена</button>
            <button type="button" disabled={reportBusy || !reportNote.trim() || shortAsk === 'report'} onClick={() => submitReport()} className={primaryBtn}>
              {reportBusy ? 'Сохраняю…' : 'Сохранить отчёт'}
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
}

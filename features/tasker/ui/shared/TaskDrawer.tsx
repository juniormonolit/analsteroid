'use client';
// Карточка задачи Задачника (ТЗ: «снимок → текущее значение (живое) → вердикт, чек-лист заказчиков,
// ссылка в Битрикс»). Drawer: справа на десктопе, на весь экран на телефоне.
// «Текущее» — POST /api/tasker/snapshot за период «с постановки по сегодня» (тот же расчёт, что замер).
// Смена статуса кнопками — для тача, где перетаскивания нет (и как явная альтернатива на десктопе).
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckSquare, CloudOff, ExternalLink, Square } from 'lucide-react';
import { Drawer } from '@/components/ui/Drawer';
import { useAppMode } from '@/lib/hooks/useAppMode';
import {
  TASKER_METRIC_GROUP_LABELS, TASKER_VERDICT_LABELS,
  type Snapshot, type TaskerSnapshotResponse, type TaskerTask,
} from '../../types';
import { DealSnapshotCard } from '../create/DealTaskDrawer';
import { DealTaskPanel } from '../deal/DealTaskPanel';
import { BOARD_COLUMN_LABELS, VERDICT_CLS, boardColumn, cleanName, executorOf, fmtD, fmtDT, fmtValue, isOverdue, moveTargets, mskDay, statusLockReason, TASK_KIND_LABELS, todayMsk, type MoveTarget } from './format';
import { ManagerTrainingHistory } from '@/features/tasker/trainings/ui/ManagerTrainingHistory';
import { TASKS_KEY, patchTask, useTaskerMetrics } from './api';
import { DeadlineHistory, PostponeBadge, PracticeOnManagerNote, ReturnedNote, ReviewActions } from './TaskControl';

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
  const enabled = t.kind !== 'deal' && t.status !== 'result' && from <= to;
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

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3 py-1.5">
      <span className="shrink-0 text-[var(--color-text-muted)]">{label}</span>
      <span className="min-w-0 text-right tabular-nums text-[var(--color-text)]">{children}</span>
    </div>
  );
}

type TaskDrawerProps = {
  task: TaskerTask;
  mock: boolean;
  onClose: () => void;
  /** doneNote — при s='done' («Что сделано», обязательно). Promise<boolean> — принял ли сервер (форма закрывается). */
  onStatus: (t: TaskerTask, s: MoveTarget, doneNote?: string) => void | Promise<boolean>;
  busy?: boolean;
};

/** Задача по сделке — широкая карточка по образцу больших чеков (ответ менеджера, Принять/Возобновить, чат; 02.12). */
export function TaskDrawer(props: TaskDrawerProps) {
  return props.task.kind === 'deal' ? <DealTaskPanel {...props} /> : <MetricTaskDrawer {...props} />;
}

function MetricTaskDrawer({ task: t, mock, onClose, onStatus, busy }: TaskDrawerProps) {
  const live = useLiveValue(t, mock);
  // Внутри портала ссылки на Битрикс открываем в нём же (_top), иначе — новой вкладкой.
  const { isBitrixIframe } = useAppMode();
  const linkTarget = isBitrixIframe ? '_top' : '_blank';
  const overdue = isOverdue(t);
  const targets = moveTargets(t);
  const { kind, doneNote, doneAt } = t;
  const canChangeStatus = targets.length > 0;
  const executor = executorOf(t);
  const lockReason = canChangeStatus ? null : statusLockReason(t);
  // «Сейчас»: загрузка ≠ пусто. Пусто (нет данных с постановки) — явной фразой, а не вечным «…».
  const liveEmpty = !live.isLoading && !live.error && (live.data == null || live.data.value == null);
  const minNote = useTaskerMetrics(mock).data?.doneNoteMin ?? DEFAULT_DONE_NOTE_MIN;
  const [completing, setCompleting] = useState(false);
  const [note, setNote] = useState('');
  const noteLen = note.trim().length;
  // Короче порога — не блокируем, а переспрашиваем (shortAsk); пустой — нельзя.
  const [shortAsk, setShortAsk] = useState<'done' | 'report' | null>(null);
  // Закрыта без отчёта (в т.ч. в Битриксе) — отчёт дописывается здесь (PATCH только doneNote).
  const qc = useQueryClient();
  const [reporting, setReporting] = useState(false);
  const [reportNote, setReportNote] = useState('');
  const [reportBusy, setReportBusy] = useState(false);
  const [reportErr, setReportErr] = useState<string | null>(null);
  const canReport = !!t.canReport;
  const submitReport = async (force = false) => {
    const len = reportNote.trim().length;
    if (!len) return;
    if (len < minNote && !force) { setShortAsk('report'); return; }
    setShortAsk(null);
    setReportBusy(true); setReportErr(null);
    try {
      if (!mock) await patchTask(t.id, { doneNote: reportNote.trim() });
      setReporting(false); setReportNote('');
      qc.invalidateQueries({ queryKey: [TASKS_KEY] });
    } catch (e) {
      setReportErr(e instanceof Error ? e.message : String(e));
    } finally {
      setReportBusy(false);
    }
  };
  const submitDone = async (force = false) => {
    if (!noteLen) return;
    if (noteLen < minNote && !force) { setShortAsk('done'); return; }
    setShortAsk(null);
    const ok = await onStatus(t, 'done', note.trim());
    if (ok !== false) { setCompleting(false); setNote(''); }
  };

  return (
    <Drawer open onOpenChange={o => { if (!o) onClose(); }} title={kind === 'deal' ? `Сделка #${t.dealId ?? '?'} · ${t.manager.name}` : `${t.metricLabel} · ${t.manager.name}`} desktopWidth="sm:max-w-lg">
      <div className="flex min-w-0 flex-col gap-5 text-sm">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
          <span className="rounded-full bg-[var(--color-accent-soft)] px-2 py-0.5 font-medium text-[var(--color-accent)]">{BOARD_COLUMN_LABELS[boardColumn(t)]}</span>
          <span className="rounded-full border border-[var(--color-border)] px-2 py-0.5 text-[var(--color-text-muted)]">{TASKER_METRIC_GROUP_LABELS[t.metricGroup]}</span>
          {kind && <span className="rounded-full border border-[var(--color-border)] px-2 py-0.5 font-medium text-[var(--color-text)]">{TASK_KIND_LABELS[kind]}</span>}
          {overdue && <span className="rounded-full bg-[var(--color-negative-soft)] px-2 py-0.5 font-medium text-[var(--color-negative)]">просрочена</span>}
          {t.noReport && <span className="rounded-full bg-[var(--color-negative-soft)] px-2 py-0.5 font-medium text-[var(--color-negative)]">закрыта без отчёта</span>}
          <PostponeBadge t={t} />
          {t.trainingMissedAt && <span className="rounded-full bg-[var(--color-negative-soft)] px-2 py-0.5 font-medium text-[var(--color-negative)]" title="Задача не закрыта: менеджер снова в очереди тренера на следующее занятие">не был на обучении</span>}
          {t.verdict && <span className={`rounded-full px-2 py-0.5 font-medium ${VERDICT_CLS[t.verdict]}`}>{TASKER_VERDICT_LABELS[t.verdict]}</span>}
        </div>

        <ReturnedNote t={t} />
        <PracticeOnManagerNote t={t} mock={mock} />

        {t.syncState !== 'synced' && (
          <div className="flex items-start gap-2 rounded-lg bg-[var(--color-negative-soft)] p-3 text-[var(--color-negative)]">
            <CloudOff size={16} className="mt-0.5 shrink-0" aria-hidden />
            <span className="min-w-0 break-words">{t.syncState === 'pending' ? 'Задача ещё отправляется в Битрикс.' : `Не ушла в Битрикс: ${t.syncError ?? 'ошибка'}`}</span>
          </div>
        )}

        {kind === 'deal' && (
          <section aria-label="Сделка" className="flex min-w-0 flex-col gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">Сделка</h3>
            {t.deal ? <DealSnapshotCard s={t.deal} note={<span className="text-[11px] text-[var(--color-text-muted)]">при постановке, {fmtD(t.deal.at)}</span>} />
              : <p className="text-[var(--color-text-muted)]">Снимка сделки нет (#{t.dealId ?? '?'})</p>}
            {t.dealResult ? (
              <DealSnapshotCard s={t.dealResult} note={<span className="text-[11px] text-[var(--color-text-muted)]">на проверке, {fmtD(t.dealResult.at)}</span>} />
            ) : (
              <p className="text-xs text-[var(--color-text-muted)]">К сроку ({fmtD(t.deadline)}) Задачник сам проверит сделку: сменила стадию, продана, проиграна или без движения.</p>
            )}
          </section>
        )}

        {/* Снимок → текущее → вердикт */}
        {kind !== 'deal' && <section aria-label="Цифры" className="min-w-0">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
            Цифры {t.higherIsBetter ? '(больше — лучше)' : '(меньше — лучше)'}
          </h3>
          <div className="grid min-w-0 grid-cols-3 gap-2">
            <div className="min-w-0 rounded-lg bg-[var(--color-bg-surface)] p-2 sm:p-3">
              <div className="text-xs text-[var(--color-text-muted)]">При постановке</div>
              <div className="break-words text-base font-semibold tabular-nums sm:text-lg">{fmtValue(t.snapshot.value, t.format)}</div>
              <div className="text-xs text-[var(--color-text-muted)]">{fmtD(t.period.from)}–{fmtD(t.period.to)}</div>
            </div>
            <div className="min-w-0 rounded-lg bg-[var(--color-bg-surface)] p-2 sm:p-3">
              <div className="text-xs text-[var(--color-text-muted)]">{t.status === 'result' ? 'На замере' : 'Сейчас'}</div>
              {t.status === 'result' ? (
                <>
                  <div className="break-words text-base font-semibold tabular-nums sm:text-lg">{fmtValue(t.measuredValue, t.format)}</div>
                  <div className="text-xs text-[var(--color-text-muted)]">{t.measuredAt ? fmtD(t.measuredAt) : ''}</div>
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
              <div className="text-xs text-[var(--color-text-muted)]">замер {fmtD(t.controlDate)}</div>
            </div>
          </div>
          <div className="mt-2 min-w-0 divide-y divide-[var(--color-border)] text-xs">
            <Row label={t.snapshot.deptName ? `Среднее · ${t.snapshot.deptName}` : 'Среднее отдела'}>{fmtValue(t.snapshot.deptAvg, t.format)}</Row>
            <Row label="Своё среднее за 6 мес.">{fmtValue(t.snapshot.ownAvg6m, t.format)}</Row>
            {!t.snapshot.enoughData && <Row label="Объём при постановке">мало данных{t.snapshot.denominator != null ? ` (${t.snapshot.denominator})` : ''}</Row>}
          </div>
        </section>}

        <section aria-label="Кто и когда" className="min-w-0 divide-y divide-[var(--color-border)]">
          <Row label="Менеджер">{cleanName(t.manager.name)}</Row>
          {/* Тот же исполнитель и та же роль, что на карточке доски (executorOf). */}
          {executor && (
            <Row label={executor.role ? `Ведёт · ${executor.role}` : 'Ведёт'}>
              {executor.role === 'менеджер' ? `${cleanName(executor.person.name)} (сам)` : cleanName(executor.person.name)}
            </Row>
          )}
          {t.rop && executor?.role !== 'РОП' && <Row label={kind === 'deal' ? 'Соисполнитель · РОП' : 'РОП'}>{cleanName(t.rop.name)}</Row>}
          {t.director && <Row label="Наблюдатель">{cleanName(t.director.name)}</Row>}
          <Row label="Поставил">{cleanName(t.creator.name)}</Row>
          <Row label="Срок"><span className={overdue ? 'font-medium text-[var(--color-negative)]' : ''}>{fmtDT(t.deadline)}</span></Row>
          {t.slotStart && <Row label="Сессия">{fmtDT(t.slotStart)} · {t.durationMin} мин</Row>}
          <Row label="Контрольная дата">{fmtD(t.controlDate)}</Row>
          {t.taskControl && <Row label="Контроль">сдача → приёмка постановщиком</Row>}
        </section>

        <DeadlineHistory t={t} mock={mock} />

        {/* Задача с контролем постановщика (собрание 03.12 п.1): сдал исполнитель → «Принять» / «Вернуть». */}
        {t.taskControl && <ReviewActions t={t} mock={mock} />}

        {t.noReport && (
          <section aria-label="Нет отчёта" className="flex min-w-0 flex-col gap-2 rounded-lg border border-[var(--color-negative)]/40 bg-[var(--color-negative-soft)] p-3">
            <p className="text-[13px] leading-snug text-[var(--color-negative)]">
              Задачу закрыли без отчёта «Что сделано» (скорее всего — прямо в Битриксе). Директор не видит, что сделано с менеджером.
            </p>
            {canReport && !reporting && (
              <button type="button" onClick={() => setReporting(true)}
                className="inline-flex min-h-11 self-start items-center rounded-lg bg-[var(--color-accent)] px-4 text-sm font-semibold text-[var(--color-text-inverse)]">Написать отчёт</button>
            )}
            {reporting && (
              <div className="flex min-w-0 flex-col gap-2">
                <label htmlFor={`report-${t.id}`} className="text-xs font-semibold text-[var(--color-text-muted)]">Что сделано</label>
                <ReportField id={`report-${t.id}`} value={reportNote} onChange={v => { setReportNote(v); if (shortAsk === 'report') setShortAsk(null); }} min={minNote} />
                {shortAsk === 'report' && <ShortNoteConfirm len={reportNote.trim().length} min={minNote} busy={reportBusy} onSend={() => submitReport(true)} onEdit={() => setShortAsk(null)} />}
                {reportErr && <p role="alert" className="text-xs text-[var(--color-negative)]">{reportErr}</p>}
                <div className="flex min-w-0 flex-wrap gap-2">
                  <button type="button" disabled={reportBusy || !reportNote.trim() || shortAsk === 'report'} onClick={() => submitReport()}
                    className="inline-flex min-h-11 items-center rounded-lg bg-[var(--color-accent)] px-4 text-sm font-semibold text-[var(--color-text-inverse)] disabled:opacity-50">
                    {reportBusy ? 'Сохраняю…' : 'Сохранить отчёт'}
                  </button>
                  <button type="button" disabled={reportBusy} onClick={() => { setReporting(false); setReportNote(''); setShortAsk(null); }}
                    className="inline-flex min-h-11 items-center rounded-lg border border-[var(--color-border)] px-4 text-sm hover:bg-[var(--color-bg-hover)]">Отмена</button>
                </div>
              </div>
            )}
          </section>
        )}

        {doneNote && (
          <section aria-label="Что сделано" className="min-w-0">
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">Что сделано{doneAt ? ` · ${fmtDT(doneAt)}` : ''}</h3>
            <p className="whitespace-pre-line break-words rounded-lg bg-[var(--color-bg-surface)] p-3 text-[var(--color-text)]">{doneNote}</p>
          </section>
        )}

        {t.body.trim() && (
          <section aria-label="Рекомендации" className="min-w-0">
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">Рекомендации</h3>
            <p className="whitespace-pre-line break-words rounded-lg bg-[var(--color-bg-surface)] p-3 text-[var(--color-text)]">{t.body}</p>
          </section>
        )}

        {t.checklist.length > 0 && (
          <section aria-label="Заказчики" className="min-w-0">
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
              Заказчики из повторки · {t.checklist.filter(c => c.done).length}/{t.checklist.length}
            </h3>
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

        {/* Обучения менеджера (сессия D): на что, зачем, кто отправил, был ли, что изменилось. */}
        {!mock && (
          <section aria-label="Обучения менеджера" className="min-w-0">
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">Обучения менеджера</h3>
            <ManagerTrainingHistory managerId={t.manager.id} compact focusEventId={t.trainingEventId} focusTaskId={t.id} />
          </section>
        )}

        {t.canChangeStatus && t.kind !== 'deal' && !t.sessionId && !t.trainingEventId && (t.status === 'new' || t.status === 'in_progress') && t.bitrixTaskId != null && (
          <PlanBlock key={`${t.id}|${t.slotStart ?? ''}`} t={t} mock={mock} />
        )}

        {canChangeStatus && (
          <section aria-label="Статус" className="min-w-0">
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">Перевести в</h3>
            <div className="flex min-w-0 flex-wrap gap-1.5">
              {targets.map(s => (
                <button key={s} type="button" disabled={busy || (s === 'done' && completing)}
                  onClick={() => (s === 'done' ? setCompleting(true) : onStatus(t, s))}
                  className="inline-flex min-h-11 items-center rounded-lg border border-[var(--color-border)] px-3 text-sm hover:bg-[var(--color-bg-hover)] disabled:opacity-50">
                  {(t.status === 'done' || t.status === 'measuring') && s === 'in_progress' ? 'Вернуть в работу' : s === 'done' ? (t.submitsForReview ? 'Сдать на проверку' : 'Завершить') : BOARD_COLUMN_LABELS[s]}
                </button>
              ))}
            </div>
            {/* Завершение без контроля директора, но с результатом (собрание 23.11): текст уходит комментарием в Битрикс. */}
            {completing && (
              <div className="mt-3 flex min-w-0 flex-col gap-2 rounded-lg border border-[var(--color-border)] p-3">
                <label htmlFor={`done-note-${t.id}`} className="text-xs font-semibold text-[var(--color-text-muted)]">{t.submitsForReview ? 'Результат — что сделано' : 'Что сделано'}</label>
                <ReportField id={`done-note-${t.id}`} value={note} onChange={v => { setNote(v); if (shortAsk === 'done') setShortAsk(null); }} min={minNote} />
                {shortAsk === 'done' && <ShortNoteConfirm len={noteLen} min={minNote} busy={busy} onSend={() => submitDone(true)} onEdit={() => setShortAsk(null)} />}
                <p className="text-[11px] leading-snug text-[var(--color-text-muted)]">
                  {t.taskControl || t.submitsForReview
                    ? `Уйдёт комментарием в задачу Битрикса. Задача перейдёт в «Ждёт контроля»: закрывает её РОП/постановщик (${cleanName(t.creator.name)}) — примет или вернёт на доработку.`
                    : `Уйдёт комментарием в задачу Битрикса и будет видно директору. После завершения — автозамер ${fmtD(t.controlDate)}; ошибочно завершили — «Вернуть в работу», пока нет итога.`}
                </p>
                <div className="flex min-w-0 flex-wrap gap-2">
                  <button type="button" disabled={busy || !noteLen || shortAsk === 'done'} onClick={() => submitDone()}
                    className="inline-flex min-h-11 items-center rounded-lg bg-[var(--color-accent)] px-4 text-sm font-semibold text-[var(--color-text-inverse)] disabled:opacity-50">
                    {busy ? (t.submitsForReview ? 'Сдаю…' : 'Завершаю…') : t.submitsForReview ? 'Сдать на проверку' : 'Завершить'}
                  </button>
                  <button type="button" disabled={busy} onClick={() => { setCompleting(false); setNote(''); setShortAsk(null); }}
                    className="inline-flex min-h-11 items-center rounded-lg border border-[var(--color-border)] px-4 text-sm hover:bg-[var(--color-bg-hover)]">
                    Отмена
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        {lockReason && !(t.status === 'review' && t.canReview) && (
          <p className="rounded-lg bg-[var(--color-bg-surface)] p-3 text-xs leading-snug text-[var(--color-text-muted)]">{lockReason}</p>
        )}

        {t.bitrixUrl && (
          <a href={t.bitrixUrl} target={linkTarget} rel="noreferrer"
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[var(--color-accent)] px-4 text-sm font-medium text-[var(--color-text-inverse)] hover:bg-[var(--color-accent-hover)]">
            <ExternalLink size={16} aria-hidden /> Открыть в Битриксе
          </a>
        )}
      </div>
    </Drawer>
  );
}

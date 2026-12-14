'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, GraduationCap, MessageSquareQuote } from 'lucide-react';
import type { TaskerMetric } from '../../types';
import type { TrainingHistoryItem, TrainingHistoryResponse, TrainingLogEntry } from '../types';
import { getJson } from './api';
import { AttendanceBadge, MetricChips, OutcomeBadge, ResultLines } from './EffectBits';
import { mskDayLabel, mskTime } from './format';

const LOG_LABEL: Record<TrainingLogEntry['action'], string> = {
  enroll: 'записан(а)', unenroll: 'отписан(а)', goal: 'цель обновлена', attended: 'отмечен(а): был',
  absent: 'отмечен(а): не был', attendance_cleared: 'отметка посещения снята', enroll_failed: 'не удалось записать из задачи',
};

const fmtAt = (iso: string) => new Date(iso).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/**
 * История обучений менеджера: на что, зачем, кто отправил, был ли, что изменилось. Встраивается в карточку задачи
 * Задачника и во вкладку «Эффективность». compact — без журнала и не больше 3 последних.
 * focusEventId/focusTaskId (карточка задачи «Теория», собрание 30.11 п.4): занятие по этой задаче — первым и с явной
 * отметкой тренера «был / не был / не отмечено» и его комментарием.
 */
const historyQuery = (managerId: number | null) => ({
  queryKey: ['tasker-trainings', 'history', managerId ?? 'me'],
  queryFn: () => getJson<TrainingHistoryResponse>(`/api/tasker/trainings/history${managerId ? `?managerId=${managerId}` : ''}`),
  staleTime: 60_000,
  retry: false,
});

/**
 * Комментарии тренера для окна задачи (собрание 14.12): по занятию ЭТОЙ задачи — отдельным заметным блоком,
 * и все комментарии менеджера — для пометки «отчёт = копия комментария тренера». Тот же запрос, что у истории (кэш общий).
 * Менеджер свои комментарии тренера не видит (сервер отдаёт feedback: null) — тогда и блока нет.
 */
export function useTrainerFeedback(managerId: number | null, focusEventId: number | null, focusTaskId: number | null, enabled = true) {
  const q = useQuery({ ...historyQuery(managerId), enabled });
  return useMemo(() => {
    const items = q.data?.items ?? [];
    const focus = items.find(it => it.feedback && ((focusEventId != null && it.event.id === focusEventId) || (focusTaskId != null && it.taskerTaskId === focusTaskId))) ?? null;
    return {
      focus: focus ? { text: focus.feedback!, trainer: focus.event.trainer?.name ?? null, at: focus.event.startsAt, title: focus.event.title } : null,
      all: items.map(it => it.feedback).filter((f): f is string => !!f),
    };
  }, [q.data, focusEventId, focusTaskId]);
}

/** «Комментарий тренера» — заметным блоком (раньше строка «Тренер: …» внизу рамки, её не находили — собрание 14.12). */
export function TrainerFeedbackBlock({ text, trainer, at, title }: { text: string; trainer: string | null; at?: string | null; title?: string | null }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-lg border-l-4 border-[var(--color-accent)] bg-[var(--color-accent-soft)] px-3 py-2">
      <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-[12px] font-semibold text-[var(--color-accent)]">
        <MessageSquareQuote size={14} className="shrink-0" aria-hidden />
        Комментарий тренера{trainer ? ` · ${trainer}` : ''}
        {(at || title) && <span className="font-normal text-[var(--color-text-muted)]">{at ? `${mskDayLabel(at)}` : ''}{title ? `${at ? ', ' : ''}${title}` : ''}</span>}
      </span>
      <p className="whitespace-pre-wrap break-words text-[14px] leading-snug text-[var(--color-text)]">{text}</p>
    </div>
  );
}

export function ManagerTrainingHistory({ managerId, compact = false, focusEventId = null, focusTaskId = null, onOpenTask, hideFocusFeedback = false }: {
  managerId: number | null; compact?: boolean; focusEventId?: number | null; focusTaskId?: number | null;
  /** Открыть задачу Задачника из карточки занятия (окно задачи, собрание 14.12). Нет — ссылка на /tasker?task=. */
  onOpenTask?: (taskId: number) => void;
  /** Комментарий тренера по занятию этой задачи уже показан отдельным блоком выше — в рамке не повторять. */
  hideFocusFeedback?: boolean;
}) {
  // managerId null — свои обучения (сервер берёт bitrix id сессии).
  const q = useQuery(historyQuery(managerId));
  const [expanded, setExpanded] = useState(false);
  const metrics = useMemo(() => new Map((q.data?.metrics ?? []).map(m => [m.id, m])), [q.data]);
  if (q.isLoading) return <p className="text-[13px] text-[var(--color-text-muted)]">Загружаю обучения…</p>;
  if (q.isError) return compact ? null : <p className="text-[13px] text-[var(--color-negative)]">{(q.error as Error).message}</p>;
  const all = q.data?.items ?? [];
  if (!all.length) return <p className="text-[13px] text-[var(--color-text-muted)]">Обучений ещё не было.</p>;
  const isFocus = (it: TrainingHistoryItem) => (focusEventId != null && it.event.id === focusEventId) || (focusTaskId != null && it.taskerTaskId === focusTaskId);
  const items = [...all.filter(isFocus), ...all.filter(it => !isFocus(it))];
  const shown = compact && !expanded ? items.slice(0, 3) : items;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <ul className="flex min-w-0 flex-col gap-2">
        {shown.map(it => (
          <HistoryItem key={it.event.id} it={it} metrics={metrics} compact={compact} focus={isFocus(it)}
            hideFeedback={hideFocusFeedback && isFocus(it)} onOpenTask={onOpenTask} />
        ))}
      </ul>
      {compact && items.length > 3 && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-4">
          {/* Раскрыть здесь же (собрание 14.12: прошлые занятия и их комментарии — не уходя из окна задачи). */}
          <button type="button" onClick={() => setExpanded(v => !v)} className="inline-flex min-h-11 items-center text-[13px] text-[var(--color-accent)] underline">
            {expanded ? 'Свернуть' : `Показать все (${items.length})`}
          </button>
          <Link href={`/tasker/trainings?tab=effect${managerId ? `&manager=${managerId}` : ''}`} className="inline-flex min-h-11 items-center text-[13px] text-[var(--color-text-muted)] underline">
            Эффективность обучений
          </Link>
        </div>
      )}
    </div>
  );
}

function HistoryItem({ it, metrics, compact, focus = false, hideFeedback = false, onOpenTask }: {
  it: TrainingHistoryItem; metrics: Map<string, TaskerMetric>; compact: boolean; focus?: boolean; hideFeedback?: boolean;
  onOpenTask?: (taskId: number) => void;
}) {
  const started = new Date(it.event.startsAt).getTime() <= Date.now();
  return (
    <li className={`flex min-w-0 flex-col gap-1 rounded-lg border px-3 py-2 text-[13px] ${focus ? 'border-[var(--color-accent)]' : 'border-[var(--color-border)]'} ${!it.enrolled || it.event.cancelledAt ? 'opacity-70' : ''}`}>
      {focus && (
        <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--color-accent)]">
          Занятие по этой задаче{started && it.enrolled && !it.event.cancelledAt
            ? ` · ${it.attended === true ? 'тренер отметил: был' : it.attended === false ? 'тренер отметил: не был' : 'тренер ещё не отметил'}`
            : !started ? ' · ещё не прошло' : ''}
        </span>
      )}
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        <GraduationCap size={14} className="shrink-0 text-[var(--color-accent)]" />
        <b className={`min-w-0 break-words ${it.event.cancelledAt ? 'line-through' : ''}`}>{it.event.title}</b>
        {it.enrolled && started && !it.event.cancelledAt && <AttendanceBadge attended={it.attended} />}
        {it.outcome && <OutcomeBadge outcome={it.outcome} />}
        {!it.enrolled && <span className="text-[12px] text-[var(--color-text-muted)]">отписан(а)</span>}
      </span>
      <span className="text-[12px] text-[var(--color-text-muted)]">
        {mskDayLabel(it.event.startsAt)}, {mskTime(it.event.startsAt)}{it.event.trainer ? ` · тренер ${it.event.trainer.name}` : ''}
        {it.enrolledBy ? ` · отправил(а) ${it.enrolledBy}` : ''}{it.taskerTaskId ? ' · из задачи' : ''}
      </span>
      {it.goalMetricIds.length > 0 && <span className="flex min-w-0 flex-wrap items-center gap-1 text-[12px]">Цель: <MetricChips ids={it.goalMetricIds} metrics={metrics} /></span>}
      {it.goalNote && <span className="break-words text-[12px] text-[var(--color-text-secondary)]">«{it.goalNote}»</span>}
      {it.feedback && !hideFeedback && <TrainerFeedbackBlock text={it.feedback} trainer={it.event.trainer?.name ?? null} />}
      <ResultLines results={it.results} metrics={metrics} />
      {/* Прошлая задача по занятию открывается (собрание 14.12): в её окне — весь чат, все комментарии. */}
      {it.taskCancelled && (
        <span className="break-words rounded-md bg-[var(--color-bg-hover)] px-2 py-1 text-[12px] text-[var(--color-text-secondary)]">
          Задача снята {fmtAt(it.taskCancelled.at)}{it.taskCancelled.reason ? `: ${it.taskCancelled.reason}` : ''}
        </span>
      )}
      {it.taskerTaskId && !focus && !it.taskCancelled && (onOpenTask ? (
        <button type="button" onClick={() => onOpenTask(it.taskerTaskId!)}
          className="inline-flex min-h-11 items-center gap-1 self-start text-[13px] font-medium text-[var(--color-accent)] underline-offset-2 hover:underline">
          Открыть задачу — все комментарии <ArrowRight size={14} aria-hidden />
        </button>
      ) : (
        <Link href={`/tasker?task=${it.taskerTaskId}`}
          className="inline-flex min-h-11 items-center gap-1 self-start text-[13px] font-medium text-[var(--color-accent)] underline-offset-2 hover:underline">
          Открыть задачу <ArrowRight size={14} aria-hidden />
        </Link>
      ))}
      {!compact && it.log.length > 0 && (
        <details className="text-[12px] text-[var(--color-text-muted)]">
          <summary className="flex min-h-11 cursor-pointer items-center">Журнал ({it.log.length})</summary>
          <ul className="flex flex-col gap-0.5 pb-1">
            {it.log.map((l, i) => (
              <li key={i}>{fmtAt(l.at)} — {LOG_LABEL[l.action] ?? l.action}{l.actorName ? ` (${l.actorName})` : ''}
                {l.action === 'enroll_failed' && typeof l.details.reason === 'string' ? `: ${l.details.reason}` : ''}</li>
            ))}
          </ul>
        </details>
      )}
    </li>
  );
}

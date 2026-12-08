'use client';
// Массовые действия Задачника (решение владельца 08.12, п.3: «Принять / На доработку / Перенести срок» — утверждено).
// Каждое действие — тот же PATCH /api/tasker/tasks/:id, что у кнопки в окне задачи (engine/patch.ts), по одной задаче
// подряд: права и проверки сервер делает для каждой, как у одиночного действия. Что не прошло — список с причиной.
// Подходящие задачи считаются на клиенте по тем же правилам, что кнопки окна (DealTaskPanel / MetricTaskDrawer):
//   «Принять»       — ждёт контроля и можно принимать (canReview);
//   «На доработку»  — можно принимать, и задача ждёт контроля или уже закрыта (у метрик — без итога замера);
//   «Перенести срок» — открытая задача, которую смотрящий может менять (исполнитель/постановщик/РОП; сервер решит окончательно).
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Modal } from '@/components/ui/Modal';
import { DeadlineField, mskInputToIso } from '@/features/big-deals-kanban/ui/DeadlineField';
import type { TaskerTask } from '../../types';
import { TASKS_KEY, patchTask } from '../shared/api';
import { cleanName, fmtDT, isOpen } from '../shared/format';

export type MassKind = 'accept' | 'return' | 'deadline';

const closed = (t: TaskerTask) => t.status === 'done' || t.status === 'measuring' || t.status === 'result';
export const MASS_ELIGIBLE: Record<MassKind, (t: TaskerTask) => boolean> = {
  accept: t => !!t.canReview && t.status === 'review',
  return: t => !!t.canReview && (t.status === 'review' || (closed(t) && (t.kind === 'deal' || !t.verdict))),
  deadline: t => (isOpen(t) || t.status === 'review') && (t.canChangeStatus || !!t.canReview),
};
export const MASS_LABEL: Record<MassKind, string> = { accept: 'Принять', return: 'На доработку', deadline: 'Перенести срок' };

const input = 'w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 py-2 text-base leading-snug text-[var(--color-text)] outline-none focus:border-[var(--color-accent)] sm:text-sm';
const btn = 'inline-flex min-h-11 items-center justify-center rounded-lg px-4 text-sm disabled:opacity-50';

const taskName = (t: TaskerTask) => `${cleanName(t.manager.name)} · ${t.kind === 'deal' ? t.deal?.title ?? `Сделка #${t.dealId ?? '?'}` : t.metricLabel}`;

export function MassActionModal({ kind, tasks, mock, onClose, onDone }: {
  kind: MassKind;
  /** Все выбранные — неподходящие покажем и пропустим. */
  tasks: TaskerTask[];
  mock: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const ok = tasks.filter(MASS_ELIGIBLE[kind]);
  const skipped = tasks.length - ok.length;
  const [comment, setComment] = useState('');
  const [deadline, setDeadline] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<{ done: number; failed: { t: TaskerTask; error: string }[] } | null>(null);

  const run = async () => {
    setBusy(true); setProgress(0);
    const failed: { t: TaskerTask; error: string }[] = [];
    let done = 0;
    const dl = mskInputToIso(deadline);
    for (const t of ok) {
      try {
        if (!mock) {
          if (kind === 'deadline') await patchTask(t.id, { deadline: dl! });
          else await patchTask(t.id, { review: { action: kind, comment: comment.trim() || undefined, ...(kind === 'return' && dl ? { deadline: dl } : {}) } });
        }
        done++;
      } catch (e) {
        failed.push({ t, error: e instanceof Error ? e.message : String(e) });
      }
      setProgress(p => p + 1);
    }
    setBusy(false);
    setResult({ done, failed });
    if (!mock) void qc.invalidateQueries({ queryKey: [TASKS_KEY] });
  };

  const n10 = ok.length % 10, n100 = ok.length % 100;
  const word = n10 === 1 && n100 !== 11 ? 'задача' : n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14) ? 'задачи' : 'задач';
  const title = `${MASS_LABEL[kind]} · ${ok.length} ${word}`;
  return (
    <Modal open onOpenChange={o => { if (!o && !busy) (result ? onDone() : onClose()); }} title={title} desktopWidth="sm:max-w-xl">
      <div className="flex min-w-0 flex-col gap-3 text-[13px]">
        {result ? (
          <>
            <p>Готово: <b>{result.done}</b>{result.failed.length ? <> · не вышло: <b className="text-[var(--color-negative)]">{result.failed.length}</b></> : null}.</p>
            {result.failed.length > 0 && (
              <ul className="flex max-h-60 min-w-0 flex-col gap-1 overflow-y-auto text-[12.5px]">
                {result.failed.map(f => <li key={f.t.id} className="min-w-0 break-words"><b className="font-medium">{taskName(f.t)}</b> — <span className="text-[var(--color-negative)]">{f.error}</span></li>)}
              </ul>
            )}
            <div className="flex justify-end"><button type="button" className={`${btn} bg-[var(--color-accent)] text-[var(--color-text-inverse)]`} onClick={onDone}>Закрыть</button></div>
          </>
        ) : (
          <>
            <p className="text-[12px] text-[var(--color-text-muted)]">
              {kind === 'accept' ? 'Работа принята — задачи закроются в Битриксе, комментарий уйдёт в каждую.'
                : kind === 'return' ? 'Задачи уйдут исполнителям «На доработку», комментарий — в каждую. Новый срок — по желанию.'
                : 'Новый срок уйдёт в каждую задачу Битрикса; перенос попадёт в историю сроков задачи.'}
              {' '}Действие выполняется по одной задаче, с теми же правами, что кнопка в окне задачи.
            </p>
            {skipped > 0 && (
              <p className="rounded-lg bg-[var(--color-bg-surface)] px-3 py-2 text-[12.5px] text-[var(--color-text-secondary)]">
                Пропустим {skipped} из {tasks.length}: {kind === 'accept' ? 'не ждут контроля или принимать их не вам' : kind === 'return' ? 'вернуть их нельзя или не вам' : 'закрыты или срок переносить не вам'}.
              </p>
            )}
            {kind !== 'deadline' && (
              <textarea value={comment} onChange={e => setComment(e.target.value)} rows={3}
                placeholder={kind === 'accept' ? 'Комментарий исполнителям (необязательно)' : 'Что доделать (необязательно)'} aria-label="Комментарий"
                className={`${input} min-h-[80px] resize-y`} />
            )}
            {kind !== 'accept' && (
              <DeadlineField label={kind === 'deadline' ? 'Новый срок' : 'Новый срок (необязательно)'} value={deadline} onChange={setDeadline} />
            )}
            {busy && <p className="text-[var(--color-text-muted)]">Выполняю… {progress} из {ok.length}</p>}
            <ul className="flex max-h-40 min-w-0 flex-col gap-0.5 overflow-y-auto text-[12px] text-[var(--color-text-secondary)]">
              {ok.map(t => <li key={t.id} className="min-w-0 truncate">{taskName(t)} · срок {fmtDT(t.deadline)}</li>)}
            </ul>
            <div className="flex min-w-0 flex-wrap justify-end gap-2">
              <button type="button" className={`${btn} border border-[var(--color-border)] hover:bg-[var(--color-bg-hover)]`} disabled={busy} onClick={onClose}>Отмена</button>
              <button type="button" className={`${btn} ${kind === 'return' ? 'border border-[var(--color-accent)] text-[var(--color-accent)]' : 'bg-[var(--color-accent)] text-[var(--color-text-inverse)]'}`}
                disabled={busy || !ok.length || (kind === 'deadline' && !deadline)} onClick={() => void run()}>
                {busy ? 'Выполняю…' : MASS_LABEL[kind]}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

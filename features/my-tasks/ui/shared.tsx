'use client';
// Общие части UI «Моих задач»: формат дат, статусы, строка задачи с одной главной кнопкой, плашка синхронизации.
import type { ReactNode } from 'react';
import { ArrowRightLeft, ExternalLink } from 'lucide-react';
import { useAppMode } from '@/lib/hooks/useAppMode';
import type { MyRole, MyTask, SyncInfo } from '../engine/types';

const MSK = 'Europe/Moscow';
export const fmtDT = (iso: string) => new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: MSK });
export const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: MSK });

export const STATUS_LABEL: Record<number, string> = {
  1: 'новая', 2: 'ждёт выполнения', 3: 'выполняется', 4: 'ждёт контроля', 5: 'завершена', 6: 'отложена', 7: 'отклонена',
};
export const ROLE_LABEL: Record<MyRole, string> = {
  responsible: 'исполнитель', accomplice: 'соисполнитель', creator: 'постановщик', auditor: 'наблюдатель',
};

/** Ссылка на задачу в Битриксе: внутри портала — в том же окне портала (_top), иначе — новой вкладкой (useAppMode). */
export function useBxTarget(): '_blank' | '_top' {
  return useAppMode().isBitrixIframe ? '_top' : '_blank';
}

export function SyncBanner({ sync, notes }: { sync: SyncInfo; notes?: string[] }) {
  return (
    <>
      {notes?.map((n, i) => <p key={i} className="rounded-md bg-[var(--color-bg-hover)] px-3 py-2 text-[12.5px] text-[var(--color-text-muted)]">{n}</p>)}
      {sync.stale && sync.syncedAt && (
        <p className="rounded-md bg-[var(--color-warning)]/15 px-3 py-2 text-[12.5px] text-[var(--color-warning)]">
          Данные о задачах на {fmtTime(sync.syncedAt)} — синхронизация с Битриксом отстаёт, свежие изменения могут не отображаться.
        </p>
      )}
    </>
  );
}

/** Строка задачи. Одна главная кнопка — открыть окно задачи (MVP-1); подсказка «что сделать» — текстом. */
export function TaskRow({ task, reason, overdue, roleText, need, onOpen, extra }: {
  task: MyTask; reason?: string | null; overdue?: boolean; roleText?: string | null; need?: string | null;
  onOpen: () => void; extra?: ReactNode;
}) {
  return (
    <li className="flex min-w-0 items-start gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <button type="button" onClick={onOpen} className="block min-w-0 text-left text-[14px] font-medium leading-snug hover:text-[var(--color-accent)]">
          <span className="line-clamp-2 break-words">{task.title}</span>
        </button>
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-[var(--color-text-muted)]">
          {reason && <span className={overdue ? 'font-medium text-[var(--color-negative)]' : ''}>{reason}</span>}
          {task.deadline && <span>срок {fmtDT(task.deadline)}</span>}
          {roleText && <span className="rounded bg-[var(--color-bg-hover)] px-1.5">{roleText}</span>}
          {task.priority === 2 && <span className="rounded bg-[var(--color-negative-soft)] px-1.5 text-[var(--color-negative)]">важная</span>}
          {task.groupName && <span className="min-w-0 truncate">{task.groupName}</span>}
          {task.deadlineMoves > 0 && (
            <span className="inline-flex items-center gap-0.5" title="Сколько раз переносили срок (с начала синхронизации); в скобках — сам исполнитель">
              <ArrowRightLeft size={12} aria-hidden />переносов {task.deadlineMoves}{task.deadlineMovesByExecutor ? ` (${task.deadlineMovesByExecutor})` : ''}
            </span>
          )}
          {extra}
        </div>
        {need && <div className="mt-0.5 text-[11.5px] text-[var(--color-text-secondary)]">Дальше: {need}</div>}
      </div>
      <button type="button" onClick={onOpen}
        className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-md bg-[var(--color-accent)] px-3 text-[13px] font-medium text-white hover:opacity-90 sm:min-h-9">
        Открыть
      </button>
    </li>
  );
}

export function BxTaskLink({ id }: { id: number }) {
  const target = useBxTarget();
  return (
    <a href={`https://td.monolit-crm.ru/company/personal/user/0/tasks/task/view/${id}/`} target={target} rel="noreferrer"
      className="tap-target inline-flex items-center gap-1 text-[12px] text-[var(--color-accent)] hover:underline">
      в Битриксе <ExternalLink size={12} aria-hidden />
    </a>
  );
}

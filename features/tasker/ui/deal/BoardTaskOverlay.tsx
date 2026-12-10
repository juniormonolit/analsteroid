'use client';
// Окно задачи доски ПП/БЧ поверх отчёта — из отметки «ПП N» / «БЧ N» в строке сделки (собрание 10.12, п. 1: «нажимаю
// на БЧ 1 — нельзя перейти посмотреть, что там ответили»). Тот же каркас окна задачи (TaskWindowShell: шторка,
// «Закрыть», Esc, клик по фону), но только чтение: что за задача, кто ставил и кому, результат, описание и чат из
// Битрикса. Работать с задачей — на её доске или в Битриксе (ссылки в шапке). Данные — engine/boardTask.ts.
import { useQuery } from '@tanstack/react-query';
import { TaskWindowShell, useTaskWindowNav } from '@/components/task-window/TaskWindowShell';
import { TaskChatPane } from '@/components/task-window/TaskChatPane';
import { BxLink, Section } from '@/components/task-window/Section';
import { BbText } from '@/features/big-deals-kanban/ui/BbText';
import type { TaskerBoardTaskView } from '../../types';

const MSK = 'Europe/Moscow';
const fmt = (iso: string) => new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: MSK });
const STATE: Record<TaskerBoardTaskView['state'], { label: string; cls: string }> = {
  in_progress: { label: 'в работе', cls: 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]' },
  review: { label: 'ждёт контроля', cls: 'bg-[var(--color-warning)]/15 text-[var(--color-warning)]' },
  overdue: { label: 'срок прошёл', cls: 'bg-[var(--color-negative-soft)] text-[var(--color-negative)]' },
  done: { label: 'завершена', cls: 'bg-[var(--color-positive)]/15 text-[var(--color-positive)]' },
  rejected: { label: 'отклонена', cls: 'bg-[var(--color-bg-hover)] text-[var(--color-text-muted)]' },
  cancelled: { label: 'отменена', cls: 'bg-[var(--color-bg-hover)] text-[var(--color-text-muted)]' },
};

export function BoardTaskOverlay({ taskId, onClose }: { taskId: number; onClose: () => void }) {
  const nav = useTaskWindowNav('chat');
  const q = useQuery<TaskerBoardTaskView>({
    queryKey: ['tasker', 'board-task', taskId],
    queryFn: async () => {
      const r = await fetch(`/api/tasker/deal-tasks/board-task/${taskId}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return j as TaskerBoardTaskView;
    },
    staleTime: 30_000,
  });
  const t = q.data;
  const board = t ? (t.source === 'repeat' ? 'ПП' : 'БЧ') : '';
  const open = t && (t.state === 'in_progress' || t.state === 'review' || t.state === 'overdue');
  return (
    <TaskWindowShell panelTitle={t ? `${board} · ${t.title}` : `Задача № ${taskId}`} onClose={onClose} nav={nav}
      heading={t && <span className="min-w-0 break-words font-semibold">{t.title}</span>}
      badges={t && <>
        <span className="rounded bg-[var(--color-bg-hover)] px-1.5 py-0.5 text-[12px] font-medium" title={t.groupName}>{board} · {t.groupName}</span>
        <span className={`rounded px-1.5 py-0.5 text-[12px] font-medium ${STATE[t.state].cls}`}>{STATE[t.state].label}</span>
        {t.dealId && <BxLink href={t.dealUrl} title="Сделка в Битриксе">Сделка № {t.dealId}</BxLink>}
      </>}
      deadline={t?.deadline && open ? { text: fmt(t.deadline), overdue: t.state === 'overdue' } : null}
      meta={t && <span className="text-[12px] text-[var(--color-text-muted)]">
        {t.createdAt ? `· поставлена ${fmt(t.createdAt)}` : ''}{t.closedAt && !open ? ` · закрыта ${fmt(t.closedAt)}` : ''}
      </span>}
      executor={t?.executorName ? { name: t.executorName } : null}
      people={t?.creatorName ? <span>поставил(а): <b className="font-medium text-[var(--color-text)]">{t.creatorName}</b></span> : null}
      links={t ? { copyUrl: t.url, links: [{ href: t.url, label: 'Задача в Битриксе' }, ...(t.dealUrl ? [{ href: t.dealUrl, label: 'Сделка в Битриксе' }] : [])] } : null}
      banner={<>
        {q.error && <p className="rounded-md bg-[var(--color-negative-soft)] px-3 py-2 text-[12.5px] text-[var(--color-negative)]">{(q.error as Error).message}</p>}
        {t?.bitrixError && <p className="rounded-md bg-[var(--color-bg-hover)] px-3 py-2 text-[12.5px] text-[var(--color-text-muted)]">{t.bitrixError}</p>}
        <p className="text-[11.5px] text-[var(--color-text-muted)]">Только просмотр. Ответить или закрыть — на доске {board || 'задачи'} или в Битриксе.</p>
      </>}
      left={<>
        {q.isLoading && <p className="text-[var(--color-text-muted)]">Загружаю задачу…</p>}
        {t && (
          <Section title="Результат" extra={<BxLink href={t.url}>Задача № {t.id}</BxLink>}>
            {t.results.length ? (
              <div className="flex min-w-0 flex-col gap-2">
                {t.results.map((r, i) => (
                  <div key={i} className="min-w-0 rounded-md bg-[var(--color-bg-hover)] px-3 py-2">
                    {r.at && <div className="mb-0.5 text-[11.5px] text-[var(--color-text-muted)]">{fmt(r.at)}</div>}
                    <p className="min-w-0 whitespace-pre-wrap break-words">{r.text}</p>
                  </div>
                ))}
              </div>
            ) : <p className="text-[var(--color-text-muted)]">Результата в задаче нет — ответ ищите в чате.</p>}
          </Section>
        )}
        {t && (
          <Section title="Описание">
            {t.descriptionBb ? <div className="min-w-0 rounded-md bg-[var(--color-bg-hover)] px-3 py-2"><BbText text={t.descriptionBb} /></div>
              : <p className="text-[var(--color-text-muted)]">{t.bitrixError ? 'Нет данных из Битрикса.' : 'Описания нет.'}</p>}
          </Section>
        )}
      </>}
      chat={
        <TaskChatPane messages={t ? t.chat ?? (t.bitrixError ? null : []) : null} me={t?.me ?? null}
          roles={{}} loading={q.isLoading} error={t?.bitrixError && !t.chat ? 'Чат недоступен — Битрикс не ответил' : null}
          emptyText="В чате задачи сообщений нет" composer={null} />
      } />
  );
}

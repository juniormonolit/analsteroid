'use client';
// Окно задачи «Моих задач» — тот же каркас, что у окон канбанов и Задачника (TaskWindowShell + TaskChatPane), только
// чтение (MVP-1): кто, срок, переносы, чек-лист, описание и чат из Битрикса. Действия от имени сотрудника («Принять»,
// «Сделал», «Перенести», ответ в чат) — MVP-2 (callAsUser), пока — кнопка «Открыть в Битриксе».
import { useQuery } from '@tanstack/react-query';
import { TaskWindowShell, useTaskWindowNav } from '@/components/task-window/TaskWindowShell';
import { TaskChatPane } from '@/components/task-window/TaskChatPane';
import { BxLink, Section } from '@/components/task-window/Section';
import { BbText } from '@/features/big-deals-kanban/ui/BbText';
import type { MyTaskCardView } from '../engine/types';
import { STATUS_LABEL, fmtDT, useBxTarget } from './shared';

const OPEN = new Set([1, 2, 3, 6]);

export function MyTaskOverlay({ taskId, onClose }: { taskId: number; onClose: () => void }) {
  const nav = useTaskWindowNav('task');
  const target = useBxTarget();
  const q = useQuery<MyTaskCardView>({
    queryKey: ['my-tasks', 'task', taskId],
    queryFn: async () => {
      const r = await fetch(`/api/my-tasks/task/${taskId}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return j as MyTaskCardView;
    },
    staleTime: 30_000,
  });
  const t = q.data;
  const open = t ? OPEN.has(t.status) : false;
  const overdue = !!(t?.deadline && open && Date.parse(t.deadline) < Date.now());
  return (
    <TaskWindowShell panelTitle={t ? t.title : `Задача № ${taskId}`} onClose={onClose} nav={nav}
      heading={t && <span className="min-w-0 break-words font-semibold">{t.title}</span>}
      badges={t && <>
        <span className="rounded bg-[var(--color-bg-hover)] px-1.5 py-0.5 text-[12px] font-medium">{STATUS_LABEL[t.status] ?? `статус ${t.status}`}</span>
        {t.groupName && <span className="rounded bg-[var(--color-bg-hover)] px-1.5 py-0.5 text-[12px]">{t.groupName}</span>}
        {t.dealId && <BxLink href={t.dealUrl} target={target} title="Сделка в Битриксе">Сделка № {t.dealId}</BxLink>}
      </>}
      deadline={t?.deadline && open ? { text: fmtDT(t.deadline), overdue } : null}
      meta={t && <span className="text-[12px] text-[var(--color-text-muted)]">
        {t.createdAt ? `· поставлена ${fmtDT(t.createdAt)}` : ''}{t.closedAt && !open ? ` · закрыта ${fmtDT(t.closedAt)}` : ''}
      </span>}
      executor={t?.responsibleName ? { name: t.responsibleName } : null}
      people={t && <span className="flex flex-wrap gap-x-3">
        {t.creatorName && <span>поставил(а): <b className="font-medium text-[var(--color-text)]">{t.creatorName}</b></span>}
        {t.accompliceNames.length > 0 && <span>соисполнители: {t.accompliceNames.join(', ')}</span>}
        {t.auditorNames.length > 0 && <span>наблюдатели: {t.auditorNames.join(', ')}</span>}
      </span>}
      links={t ? { copyUrl: t.url, links: [{ href: t.url, label: 'Задача в Битриксе' }, ...(t.dealUrl ? [{ href: t.dealUrl, label: 'Сделка в Битриксе' }] : [])] } : null}
      banner={<>
        {q.error && <p className="rounded-md bg-[var(--color-negative-soft)] px-3 py-2 text-[12.5px] text-[var(--color-negative)]">{(q.error as Error).message}</p>}
        {t?.bitrixError && <p className="rounded-md bg-[var(--color-bg-hover)] px-3 py-2 text-[12.5px] text-[var(--color-text-muted)]">{t.bitrixError}</p>}
        {t && (
          <div className="flex flex-wrap items-center gap-2">
            <a href={t.url} target={target} rel="noreferrer"
              className="inline-flex min-h-11 items-center rounded-md bg-[var(--color-accent)] px-4 text-[13px] font-medium text-white hover:opacity-90 sm:min-h-9">
              Открыть в Битриксе
            </a>
            <span className="text-[11.5px] text-[var(--color-text-muted)]">Принять, завершить и перенести срок прямо отсюда — в следующей версии.</span>
          </div>
        )}
      </>}
      left={<>
        {q.isLoading && <p className="text-[var(--color-text-muted)]">Загружаю задачу…</p>}
        {t && (
          <Section title={`Переносы срока${t.deadlineMoves ? ` · ${t.deadlineMoves}` : ''}`}>
            {t.deadlineLog.length ? (
              <ul className="flex min-w-0 flex-col gap-1 text-[13px]">
                {t.deadlineLog.map((m, i) => (
                  <li key={i} className="min-w-0 break-words">
                    {m.oldDeadline ? fmtDT(m.oldDeadline) : '—'} → <b className="font-medium">{m.newDeadline ? fmtDT(m.newDeadline) : '—'}</b>
                    <span className="text-[var(--color-text-muted)]"> · замечено {fmtDT(m.at)}{m.byExecutor ? ' · исполнителем' : ''}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-[var(--color-text-muted)]">Срок не переносили (с начала синхронизации).</p>}
          </Section>
        )}
        {t?.checklist && t.checklist.length > 0 && (
          <Section title={`Чек-лист · ${t.checklist.filter(x => x.done).length}/${t.checklist.length}`}>
            <ul className="flex min-w-0 flex-col gap-1 text-[13px]">
              {t.checklist.map((c, i) => (
                <li key={i} className={`min-w-0 break-words ${c.done ? 'text-[var(--color-text-muted)] line-through' : ''}`}>
                  <span aria-hidden>{c.done ? '☑' : '☐'}</span> {c.title}
                </li>
              ))}
            </ul>
          </Section>
        )}
        {t && (
          <Section title="Описание" extra={<BxLink href={t.url} target={target}>Задача № {t.id}</BxLink>}>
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

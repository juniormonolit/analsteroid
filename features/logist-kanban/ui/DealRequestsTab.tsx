'use client';
// Вкладка «Запросы» в карточке сделки (как «Карточка клиента») — /bx/deal-requests?deal=<id>. v2 (04.12): запросы —
// задачи Битрикса из проектов снабжения по этой сделке (их создаёт бизнес-процесс), GET /api/logist-kanban/v2/deal/:id.
// Видимость — та же logistScope, что у доски; сколько задач скрыто видимостью — пишем, чтобы не думали, что их нет.
// Карточка задачи — та же LogistTaskDrawer, что у логиста (чат, принять / вернуть, файлы). Новый запрос здесь не создаётся:
// его ставит бизнес-процесс при переходе сделки на стадию запроса снабженцу — как и раньше.
// Без шапки приложения (embed-layout), ширина вкладки 375–900 px: одна колонка, с sm: две. Режим — useAppMode: в iframe
// Битрикса инструкция открывается новой вкладкой (у фрейма портала нет «назад»).
// Встройка вкладки в карточку сделки Битрикса (placement.bind) — только с согласия владельца, здесь её нет.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { HelpCircle, RefreshCw } from 'lucide-react';
import { useAppMode } from '@/lib/hooks/useAppMode';
import type { LogistDealResponse, LogistTask } from '../engine/tasks/contract';
import { LogistV2Error, V2, qk, v2Fetch } from './tasks/api';
import { LogistTaskDrawer } from './tasks/LogistTaskDrawer';
import { TaskCardView } from './tasks/TaskCardView';
import { installLogistV2Mock } from './tasks/mock';

const BTN = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-medium';

export function DealRequestsTab({ dealId, mock = false }: { dealId: number; mock?: boolean }) {
  if (mock && typeof window !== 'undefined') installLogistV2Mock();
  const { isBitrixIframe } = useAppMode();
  const [taskId, setTaskId] = useState<number | null>(null);

  const q = useQuery<LogistDealResponse, LogistV2Error>({
    queryKey: qk.deal(dealId),
    queryFn: () => v2Fetch<LogistDealResponse>(`${V2}/deal/${dealId}`),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
  const d = q.data;
  const open = (d?.tasks ?? []).filter(t => t.column !== 'done');
  const closed = (d?.tasks ?? []).filter(t => t.column === 'done');
  const isManagerView = (t: LogistTask) => !!d?.viewer.bitrixId && t.manager?.id === d.viewer.bitrixId;

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-[900px] flex-col gap-3 overflow-x-hidden p-3 sm:p-4">
      <header className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-2">
        <h1 className="min-w-0 text-base font-bold text-[var(--color-text)]">Запросы логистам</h1>
        {q.isFetching && !!d && <RefreshCw size={14} className="animate-spin text-[var(--color-text-muted)]" aria-label="обновляется" />}
        <a href="/profile/logist-requests/guide" target={isBitrixIframe ? '_blank' : undefined} rel="noopener noreferrer"
          className={`${BTN} ml-auto border border-[var(--color-border)] font-normal text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]`} aria-label="Как работать?">
          <HelpCircle size={16} aria-hidden /> <span className="hidden min-[420px]:inline">Как работать?</span>
        </a>
      </header>

      {q.error && (
        <div className="rounded-lg bg-[var(--color-bg-surface)] p-4 text-sm text-[var(--color-negative)]">
          {q.error.message}
          <button type="button" onClick={() => q.refetch()} className="ml-2 min-h-11 underline">Повторить</button>
        </div>
      )}
      {q.isLoading && <div className="rounded-lg bg-[var(--color-bg-surface)] p-4 text-sm text-[var(--color-text-muted)]">Загружаю запросы по сделке…</div>}
      {d && d.tasks.length === 0 && (
        <div className="rounded-lg border border-dashed border-[var(--color-border)] p-5 text-center text-sm text-[var(--color-text-muted)]">
          {d.hidden > 0
            ? `По сделке есть запросы логистам (${d.hidden}), но они вам не видны — их видят постановщик, логист и их руководители.`
            : 'По этой сделке запросов логистам нет. Запрос ставит бизнес-процесс, когда сделка переходит на стадию «Сделал запрос снабженцу» или «Есть цена дешевле».'}
        </div>
      )}

      {open.length > 0 && <List title="Открытые" tasks={open} onOpen={t => setTaskId(t.id)} forManager={isManagerView} />}
      {closed.length > 0 && <List title="Закрытые" tasks={closed} onOpen={t => setTaskId(t.id)} forManager={isManagerView} />}
      {d && d.tasks.length > 0 && d.hidden > 0 && (
        <p className="text-[12px] text-[var(--color-text-muted)]">Ещё {d.hidden} — не видны вам по правам (их видят постановщик, логист и руководители).</p>
      )}

      {taskId !== null && (
        <LogistTaskDrawer key={taskId} taskId={taskId} hint={d?.tasks.find(t => t.id === taskId) ?? null} onClose={() => setTaskId(null)} />
      )}
    </div>
  );
}

function List({ title, tasks, onOpen, forManager }: { title: string; tasks: LogistTask[]; onOpen: (t: LogistTask) => void; forManager: (t: LogistTask) => boolean }) {
  return (
    <section className="flex min-w-0 flex-col gap-1.5">
      <h2 className="text-[12.5px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">{title} · {tasks.length}</h2>
      <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
        {tasks.map(t => <TaskCardView key={t.id} task={t} onOpen={onOpen} showStatus forManager={forManager(t)} />)}
      </div>
    </section>
  );
}

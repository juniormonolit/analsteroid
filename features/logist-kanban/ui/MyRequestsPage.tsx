'use client';
// «Запросы логистам» в ЛК менеджера — v2 (04.12): все задачи проектов снабжения, где он постановщик (их ставит бизнес-процесс
// по его сделкам), открытые + закрытые за 90 дней. GET /api/logist-kanban/v2/my → LogistMyResponse.
// Группы: «Ждут меня» — логист ответил (задача ждёт контроля: принять или вернуть) или задал вопрос в чате;
// «У логиста» — в работе, от менеджера ничего не нужно; «Закрытые»; «Все».
// Карточка — та же LogistTaskDrawer, что у логиста (?task=<id> — ссылка на конкретную задачу): чат, принять, вернуть.
// Группы — чипами с переносом строки (правило 12 — без горизонтальной ленты).
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { HelpCircle, RefreshCw } from 'lucide-react';
import { enumParam, intParam, useUrlState } from '@/lib/hooks/useUrlState';
import type { LogistMyResponse, LogistTask } from '../engine/tasks/contract';
import { LogistV2Error, V2, qk, v2Fetch } from './tasks/api';
import { BTN_IDLE } from './tasks/BoardFilters';
import { LogistTaskDrawer } from './tasks/LogistTaskDrawer';
import { TaskCardView } from './tasks/TaskCardView';

const GROUPS = ['waiting_me', 'at_logist', 'closed', 'all'] as const;
type Group = (typeof GROUPS)[number];

const GROUP_LABEL: Record<Group, string> = { waiting_me: 'Ждут меня', at_logist: 'У логиста', closed: 'Закрытые', all: 'Все' };
const GROUP_HINT: Record<Group, string> = {
  waiting_me: 'Логист ответил — примите ответ или верните на доработку; или логист задал вопрос — ответьте в чате',
  at_logist: 'Логист работает над запросом — от вас ничего не нужно',
  closed: 'Принятые и закрытые за 90 дней',
  all: 'Все ваши запросы: открытые и закрытые за 90 дней',
};

const waitingMe = (t: LogistTask) => t.column === 'control' || t.waitingManager;
const inGroup = (t: LogistTask, g: Group): boolean => {
  switch (g) {
    case 'waiting_me': return waitingMe(t);
    case 'at_logist': return (t.column === 'new' || t.column === 'in_work') && !t.waitingManager;
    case 'closed': return t.column === 'done';
    default: return true;
  }
};

export function MyRequestsPage() {
  const [taskId, setTaskId] = useUrlState('task', { ...intParam(0), mode: 'push' });
  const [groupParam, setGroup] = useUrlState('group', enumParam(GROUPS, 'waiting_me'));

  const q = useQuery<LogistMyResponse, LogistV2Error>({
    queryKey: qk.my(),
    queryFn: () => v2Fetch<LogistMyResponse>(`${V2}/my?days=90`),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
  const d = q.data;
  const count = (g: Group) => (d ? d.tasks.filter(t => inGroup(t, g)).length : 0);
  // Пусто в «Ждут меня» — сразу показываем, что у логиста (первый заход не должен быть пустым экраном).
  const group: Group = d && groupParam === 'waiting_me' && !count('waiting_me') ? (count('at_logist') ? 'at_logist' : 'all') : groupParam;
  const tasks = (d?.tasks ?? []).filter(t => inGroup(t, group));
  const chip = (on: boolean) => `inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-sm ${on ? 'border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent)]' : 'border-[var(--color-border)] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'}`;
  const hint = d?.tasks.find(t => t.id === taskId) ?? null;

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-[1200px] flex-col gap-3 p-3 sm:p-5">
      <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="text-xl font-extrabold text-[var(--color-text)]">Запросы логистам</h1>
        {q.isFetching && !!d && <RefreshCw size={14} className="animate-spin text-[var(--color-text-muted)]" aria-label="обновляется" />}
        <Link href="/profile/logist-requests/guide" className={`${BTN_IDLE} sm:ml-auto`} aria-label="Как работать?">
          <HelpCircle size={16} aria-hidden /> <span className="hidden min-[420px]:inline">Как работать?</span>
        </Link>
      </header>

      <div className="flex min-w-0 flex-wrap gap-1.5" role="group" aria-label="Какие запросы показать">
        {GROUPS.map(g => (
          <button key={g} type="button" aria-pressed={group === g} onClick={() => setGroup(g)} title={GROUP_HINT[g]} className={chip(group === g)}>
            {GROUP_LABEL[g]}
            <span className={`tabular-nums ${g === 'waiting_me' && count(g) ? 'rounded-full bg-[var(--color-positive)] px-1.5 text-[11px] font-bold text-[var(--color-text-inverse)]' : 'opacity-70'}`}>{count(g)}</span>
          </button>
        ))}
      </div>
      <p className="text-[12.5px] text-[var(--color-text-muted)]">{GROUP_HINT[group]}</p>

      {q.error && (
        <div className="rounded-lg bg-[var(--color-bg-surface)] p-4 text-sm text-[var(--color-negative)]">
          {q.error.message}
          <button type="button" onClick={() => q.refetch()} className="ml-2 min-h-11 underline">Повторить</button>
        </div>
      )}
      {q.isLoading && <div className="rounded-lg bg-[var(--color-bg-surface)] p-4 text-sm text-[var(--color-text-muted)]">Загружаю запросы из Битрикса…</div>}
      {d && tasks.length === 0 && (
        <div className="rounded-lg border border-dashed border-[var(--color-border)] p-6 text-center text-sm text-[var(--color-text-muted)]">
          {d.tasks.length === 0
            ? 'Запросов логистам за 90 дней нет. Запрос ставит бизнес-процесс Битрикса, когда сделка переходит на стадию «Сделал запрос снабженцу» или «Есть цена дешевле».'
            : 'Здесь пусто.'}
        </div>
      )}

      <div className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
        {tasks.map(t => <TaskCardView key={t.id} task={t} onOpen={x => setTaskId(x.id)} showStatus forManager />)}
      </div>

      {taskId > 0 && <LogistTaskDrawer key={taskId} taskId={taskId} hint={hint} navSection="logist-my" onClose={() => setTaskId(0)} />}
    </div>
  );
}

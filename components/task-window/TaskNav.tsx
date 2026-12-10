'use client';
// «← Предыдущая» и «Недавние задачи» в шапке окна задачи (ТЗ 08.12 «единый канбан», этап 5). Хранилища и правила — в
// ./recent.ts. Работает одинаково во всех четырёх режимах useAppMode: в iframe Битрикса браузерного «Назад» нет —
// поэтому кнопка ← есть всегда, когда в этой вкладке была задача до текущей; в PWA и браузере ?task= пушится в
// историю, и жест/кнопка «Назад» делают то же самое (след при этом снимается так же — см. stepTrail).
// Переход — router.push: окно другого раздела открывается на его странице с ?task=, той же — без перезагрузки доски.
import { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Columns3, History, ListChecks, Repeat2, Truck } from 'lucide-react';
import { Popover } from '@/components/ui/Popover';
import { TASK_SECTIONS, markBack, previousOf, readRecent, rememberOpened, taskHref, type RecentTask, type TaskRef, type TaskSection } from './recent';

const SECTION_ICON: Record<TaskSection, typeof Columns3> = { big: Columns3, repeat: Repeat2, tasker: ListChecks, logist: Truck, 'logist-my': Truck };

/** Логин смотрящего — ключ «Недавних» (тот же запрос, что у отчётов и Задачника, без второго обращения). */
function useLogin(): string | null | undefined {
  const { data } = useQuery<{ login?: string } | null>({
    queryKey: ['auth-session'],
    queryFn: async () => {
      const res = await fetch('/api/auth/session');
      if (!res.ok) return null;
      const j = await res.json();
      return j.user ?? null;
    },
    staleTime: 60_000,
  });
  return data === undefined ? undefined : (data?.login ?? null);
}

function when(at: number, now = Date.now()): string {
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return 'только что';
  if (min < 60) return `${min} мин назад`;
  const d = new Date(at);
  const hm = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  if (at >= today.getTime()) return `сегодня ${hm}`;
  if (at >= today.getTime() - 86_400_000) return `вчера ${hm}`;
  return `${d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })} ${hm}`;
}

const btn = 'tap-target inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-2 text-[12.5px] font-medium text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]';

export function TaskNav({ current }: { current: TaskRef }) {
  const router = useRouter();
  const pathname = usePathname();
  const login = useLogin();
  const [prev, setPrev] = useState<TaskRef | null>(null);
  const [open, setOpen] = useState(false);
  const [recent, setRecent] = useState<RecentTask[]>([]);
  const { section, id, title } = current;

  // Запись — при открытии окна (и когда стал известен логин: до него пишем только след вкладки). Следующим тиком:
  // при браузерном «Назад» роутер Next рисует новую задачу ещё внутри popstate, раньше нашей отметки markBack.
  useEffect(() => {
    const h = window.setTimeout(() => {
      rememberOpened({ section, id, title }, login);
      setPrev(previousOf({ section, id }));
    }, 0);
    return () => window.clearTimeout(h);
  }, [section, id, title, login]);

  const go = (t: { section: TaskSection; id: number }) => {
    setOpen(false);
    router.push(taskHref(t, { pathname, search: window.location.search }), { scroll: false });
  };
  const others = recent.filter(r => !(r.section === section && r.id === id));

  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      {prev && (
        <button type="button" onClick={() => { markBack(); go(prev); }} className={btn} aria-label={`Предыдущая задача: ${prev.title}`}
          title={`Предыдущая: ${TASK_SECTIONS[prev.section].label} · ${prev.title}`}>
          <ArrowLeft size={15} strokeWidth={2.25} aria-hidden /><span className="hidden sm:inline">Предыдущая</span>
        </button>
      )}
      <Popover open={open} onOpenChange={o => { if (o) setRecent(readRecent(login ?? null)); setOpen(o); }} align="start"
        className="w-[340px] max-w-[calc(100vw-16px)] p-1"
        trigger={
          <button type="button" className={btn} aria-label="Недавние задачи" title="Недавние задачи (все разделы)">
            <History size={15} aria-hidden /><span className="hidden sm:inline">Недавние</span>
          </button>
        }>
        <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">Недавние задачи</div>
        {others.length === 0 ? (
          <p className="px-2.5 pb-2.5 pt-1 text-[12.5px] text-[var(--color-text-muted)]">Пока пусто — здесь появятся задачи, которые вы открывали в больших чеках, повторке, Задачнике и запросах логистам.</p>
        ) : (
          <ul className="flex flex-col">
            {others.map(r => {
              const Icon = SECTION_ICON[r.section];
              return (
                <li key={`${r.section}:${r.id}`}>
                  <button type="button" onClick={() => go(r)}
                    className="flex min-h-11 w-full min-w-0 items-start gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-[var(--color-bg-hover)]">
                    <Icon size={15} className="mt-0.5 shrink-0 text-[var(--color-text-muted)]" aria-hidden />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="line-clamp-2 break-words text-[13px] text-[var(--color-text)]">{r.title}</span>
                      <span className="text-[11.5px] text-[var(--color-text-muted)]">{TASK_SECTIONS[r.section].label} · {when(r.at)}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Popover>
    </span>
  );
}

'use client';
// «Резюме по менеджеру» (собрание 14.12, п.6 — вариант (b) владельца): автоматическая карточка из готовых данных —
// проседающие показатели против отдела за последний полный месяц, последние комментарии тренера, ошибки в тестах,
// задачи менеджеру с итогом замера и «Поставить задачу» с подставленными менеджером и показателем.
// Показывается в окне задачи «Практика»/«Теория» и в карточке менеджера. Сам менеджер её не видит (сервер — 403,
// карточка молчит). Первый расчёт — прогоны отчёта по каждому показателю шаблонов, поэтому в окне задачи карточка
// свёрнута до клика (состояние помнится), в карточке менеджера — раскрыта.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, ClipboardPlus, FileWarning, MessageSquareQuote, TrendingDown } from 'lucide-react';
import { TASKER_KIND_LABELS, TASKER_VERDICT_LABELS, type TaskerManagerSummary } from '../../types';
import { fmtGap } from '../../managerSummaryCore';
import { CreateTaskDrawer } from '../create/CreateTaskDrawer';
import { VERDICT_CLS, fmtD, fmtValue } from '../shared/format';

const LS_KEY = 'tasker:manager-summary:open';

class HttpError extends Error { constructor(msg: string, public status: number) { super(msg); } }

export function useManagerSummary(managerId: number | string, enabled: boolean) {
  return useQuery<TaskerManagerSummary>({
    queryKey: ['tasker', 'manager-summary', String(managerId)],
    queryFn: async () => {
      const r = await fetch(`/api/tasker/managers/${managerId}/summary`);
      if (!r.ok) throw new HttpError((await r.json().catch(() => null))?.error ?? `Ошибка ${r.status}`, r.status);
      return r.json();
    },
    enabled,
    staleTime: 10 * 60_000,
    retry: false,
  });
}

const subCls = 'mb-1.5 flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]';

export function ManagerSummaryBody({ s, canAssign, onCreate }: {
  s: TaskerManagerSummary;
  canAssign: boolean;
  onCreate: (metricId?: string) => void;
}) {
  const per = `${fmtD(s.period.from)}–${fmtD(s.period.to)}`;
  return (
    <div className="flex min-w-0 flex-col gap-4 text-[13px]">
      {/* Показатели против отдела */}
      <div className="min-w-0">
        <div className={subCls}><TrendingDown size={14} aria-hidden /> Проседает против отдела · {per}</div>
        {s.weak.length === 0 ? (
          <p className="text-[var(--color-text-secondary)]">
            {s.compared ? `Ни один из ${s.compared} показателей шаблонов не ниже отдела${s.manager.deptName ? ` «${s.manager.deptName}»` : ''}.` : 'Сравнить не с чем: мало данных за месяц.'}
          </p>
        ) : (
          <ul className="flex min-w-0 flex-col gap-1.5">
            {s.weak.map(m => (
              <li key={m.metricId} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-[var(--color-bg-surface)] px-3 py-2">
                <span className="min-w-0 flex-1 basis-40 break-words font-medium text-[var(--color-text)]">{m.label}</span>
                <span className="tabular-nums text-[var(--color-text-secondary)]">
                  {fmtValue(m.value, m.format)} <span className="text-[var(--color-text-muted)]">· отдел {fmtValue(m.deptAvg, m.format)}</span>
                </span>
                <span className="rounded bg-[var(--color-negative-soft)] px-1.5 py-0.5 text-[12px] font-semibold tabular-nums text-[var(--color-negative)]">
                  {fmtGap(m.gap, m.gapUnit)}
                </span>
                {canAssign && (
                  <button type="button" onClick={() => onCreate(m.metricId)}
                    className="inline-flex min-h-11 items-center gap-1 text-[13px] text-[var(--color-accent)] hover:underline sm:min-h-8">
                    <ClipboardPlus size={14} aria-hidden /> Поставить задачу
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {s.compared > 0 && s.weak.length > 0 && (
          <p className="mt-1 text-[12px] text-[var(--color-text-muted)]">
            Сравнили {s.compared} показателей шаблонов Задачника; не ниже отдела — {s.okCount}.
          </p>
        )}
        {s.failed.length > 0 && (
          <p className="mt-1 text-[12px] text-[var(--color-warning,var(--color-text-muted))]">Не посчитались: {s.failed.join(', ')}.</p>
        )}
      </div>

      {/* Комментарии тренера */}
      <div className="min-w-0">
        <div className={subCls}><MessageSquareQuote size={14} aria-hidden /> Комментарии тренера</div>
        {s.feedback.length === 0 ? <p className="text-[var(--color-text-secondary)]">Комментариев тренера ещё нет.</p> : (
          <ul className="flex min-w-0 flex-col gap-1.5">
            {s.feedback.map(f => (
              <li key={f.eventId} className="min-w-0 border-l-4 border-[var(--color-accent)] bg-[var(--color-accent-soft)] px-3 py-2">
                <div className="text-[12px] text-[var(--color-text-muted)]">{fmtD(f.at)} · {f.title}{f.trainer ? ` · ${f.trainer}` : ''}</div>
                <p className="whitespace-pre-line break-words text-[var(--color-text)]">{f.text}</p>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Ошибки в тестах */}
      <div className="min-w-0">
        <div className={subCls}><FileWarning size={14} aria-hidden /> Тесты</div>
        {s.tests.length === 0 ? <p className="text-[var(--color-text-secondary)]">Пройденных тестов нет.</p> : (
          <ul className="flex min-w-0 flex-col gap-1.5">
            {s.tests.map(t => (
              <li key={t.assignmentId} className="min-w-0 rounded-lg bg-[var(--color-bg-surface)] px-3 py-2">
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                  <b className="min-w-0 break-words">{t.testTitle}</b>
                  <span className="tabular-nums text-[var(--color-text-secondary)]">
                    верно {t.correct ?? '—'} из {t.total ?? '—'}{t.scorePercent != null ? ` · ${Math.round(t.scorePercent)}%` : ''}
                  </span>
                  {t.passed != null && (
                    <span className={`text-[12px] ${t.passed ? 'text-[var(--color-positive)]' : 'text-[var(--color-negative)]'}`}>{t.passed ? 'сдал' : 'не сдал'}</span>
                  )}
                  {t.submittedAt && <span className="text-[12px] text-[var(--color-text-muted)]">{fmtD(t.submittedAt)}</span>}
                </div>
                {t.wrong.length === 0 ? <div className="text-[12px] text-[var(--color-positive)]">Без ошибок</div> : (
                  <ul className="mt-1 flex min-w-0 flex-col gap-0.5 text-[12px]">
                    {t.wrong.slice(0, 5).map(w => (
                      <li key={w.n} className="min-w-0 break-words text-[var(--color-text-secondary)]">
                        <span className="font-semibold text-[var(--color-negative)]">{w.n}.</span> {w.text}
                        {w.empty && <span className="text-[var(--color-text-muted)]"> — без ответа</span>}
                      </li>
                    ))}
                    {t.wrong.length > 5 && <li className="text-[var(--color-text-muted)]">и ещё {t.wrong.length - 5}</li>}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Задачи */}
      <div className="min-w-0">
        <div className={subCls}><ClipboardPlus size={14} aria-hidden /> Задачи менеджеру</div>
        {s.tasks.length === 0 ? <p className="text-[var(--color-text-secondary)]">Задач «Практика»/«Теория» ещё не ставили.</p> : (
          <ul className="flex min-w-0 flex-col gap-1">
            {s.tasks.map(t => (
              <li key={t.id} className="min-w-0">
                <Link href={`/tasker?task=${t.id}`}
                  className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg px-2 py-1 hover:bg-[var(--color-bg-hover)]">
                  <span className="min-w-0 break-words font-medium text-[var(--color-text)]">{t.metricLabel}</span>
                  <span className="text-[12px] text-[var(--color-text-muted)]">{TASKER_KIND_LABELS[t.kind]} · {fmtD(t.createdAt)}{t.creatorName ? ` · ${t.creatorName}` : ''}</span>
                  <span className="text-[12px] tabular-nums text-[var(--color-text-secondary)]">
                    {fmtValue(t.before, t.format)} → цель {fmtValue(t.target, t.format)}{t.measured != null ? ` · замер ${fmtValue(t.measured, t.format)}` : ''}
                  </span>
                  {t.verdict ? (
                    <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${VERDICT_CLS[t.verdict]}`}>{TASKER_VERDICT_LABELS[t.verdict]}</span>
                  ) : (
                    <span className="rounded bg-[var(--color-bg-hover)] px-1.5 py-0.5 text-[11px] text-[var(--color-text-muted)]">
                      {t.open ? `в работе · замер ${fmtD(t.controlDate)}` : `замер ${fmtD(t.controlDate)}`}
                    </span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>

      {canAssign && (
        <button type="button" onClick={() => onCreate(s.weak[0]?.metricId)}
          className="inline-flex min-h-11 w-fit items-center gap-1.5 rounded-lg bg-[var(--color-accent)] px-4 text-sm font-medium text-white hover:opacity-90">
          <ClipboardPlus size={16} aria-hidden /> Поставить задачу
        </button>
      )}
    </div>
  );
}

/**
 * Карточка целиком. collapsible — в окне задачи (свёрнута до клика, состояние в localStorage); без него — раскрыта.
 * Нет прав (403) — не рендерится вовсе.
 */
export function ManagerSummaryCard({ managerId, managerName, deptName, canAssign, collapsible = false, enabled = true }: {
  managerId: number | string;
  managerName: string;
  deptName?: string | null;
  canAssign: boolean;
  collapsible?: boolean;
  enabled?: boolean;
}) {
  const [open, setOpen] = useState(!collapsible);
  useEffect(() => {
    if (collapsible && typeof window !== 'undefined' && window.localStorage.getItem(LS_KEY) === '1') setOpen(true);
  }, [collapsible]);
  const toggle = () => setOpen(o => {
    const n = !o;
    try { window.localStorage.setItem(LS_KEY, n ? '1' : '0'); } catch { /* приватный режим */ }
    return n;
  });
  const q = useManagerSummary(managerId, enabled && open);
  const [create, setCreate] = useState<{ metricId?: string } | null>(null);

  if (q.error instanceof HttpError && q.error.status === 403) return null;

  return (
    <section aria-label="Резюме по менеджеру" className="min-w-0 rounded-xl border border-[var(--color-border)] p-3 sm:p-4">
      {collapsible ? (
        <button type="button" onClick={toggle} aria-expanded={open}
          className="flex min-h-11 w-full min-w-0 flex-wrap items-center gap-x-2 text-left">
          {open ? <ChevronDown size={16} aria-hidden /> : <ChevronRight size={16} aria-hidden />}
          <span className="min-w-0 break-words text-sm font-semibold text-[var(--color-text)]">Резюме по менеджеру</span>
          {!open && <span className="min-w-0 text-[12px] text-[var(--color-text-muted)]">что проседает, тренер, тесты, задачи</span>}
        </button>
      ) : (
        <h3 className="text-sm font-semibold text-[var(--color-text)]">Резюме по менеджеру</h3>
      )}
      {open && (
        <div className="mt-2 min-w-0">
          {q.isLoading && <p className="text-[13px] text-[var(--color-text-muted)]">Считаю показатели за прошлый месяц…</p>}
          {q.isError && <p className="text-[13px] text-[var(--color-negative)]">{(q.error as Error).message}</p>}
          {q.data && <ManagerSummaryBody s={q.data} canAssign={canAssign} onCreate={metricId => setCreate({ metricId })} />}
        </div>
      )}
      {canAssign && create && (
        <CreateTaskDrawer
          open onClose={() => setCreate(null)}
          managerIds={[String(managerId)]}
          managerOptions={[{ value: String(managerId), label: managerName, hint: deptName ?? null }]}
          metricId={create.metricId}
          period={q.data?.period}
        />
      )}
    </section>
  );
}

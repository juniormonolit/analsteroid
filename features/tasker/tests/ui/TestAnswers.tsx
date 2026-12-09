'use client';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, CheckCircle2, ExternalLink, X } from 'lucide-react';
import { useAppMode } from '@/lib/hooks/useAppMode';
import { SearchSelect } from '@/components/ui/SearchSelect';
import type { AnswerReviewItem, AssignmentAnswersResponse, TestResultsResponse } from '../types';
import { TESTS_KEY, acceptTestTask, getJson } from './api';
import { BTN_PRIMARY, STATE_CLS, STATE_LABEL, fmtDay, fmtDayTime, fmtScore } from './format';

const VERDICT: Record<AnswerReviewItem['verdict'], { label: string; cls: string }> = {
  correct: { label: 'Верно', cls: 'bg-[var(--color-positive)]/12 text-[var(--color-positive)]' },
  wrong: { label: 'Ошибка', cls: 'bg-[var(--color-negative)]/10 text-[var(--color-negative)]' },
  empty: { label: 'Без ответа', cls: 'bg-[var(--color-bg-hover)] text-[var(--color-text-secondary)] ring-1 ring-[var(--color-border-strong)]' },
};

/**
 * Вкладка «Ответы» окна теста (просьба РОПа 09.12): менеджер → его попытки → ответы по каждому вопросу (что выбрал,
 * что верно, на что не ответил) + задача «Пройти тест» в Битриксе с приёмкой от имени нажавшего.
 */
export function TestAnswers({ testId, assignmentId, onSelect }: { testId: number; assignmentId: number | null; onSelect: (id: number | null) => void }) {
  const results = useQuery({
    queryKey: [...TESTS_KEY, 'results', testId],
    queryFn: () => getJson<TestResultsResponse>(`/api/tasker/tests/${testId}/results`),
  });
  const options = useMemo(() => (results.data?.rows ?? []).map(r => ({
    value: String(r.id), label: r.manager.name,
    hint: [r.departmentName, STATE_LABEL[r.state], `назначен ${fmtDay(r.assignedAt)}`].filter(Boolean).join(' · '),
  })), [results.data]);

  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm">
      <label className="flex min-w-0 flex-col gap-1">
        <span className="text-[12.5px] text-[var(--color-text-secondary)]">Менеджер</span>
        <SearchSelect options={options} value={assignmentId ? String(assignmentId) : ''} onChange={v => onSelect(v ? Number(v) : null)}
          placeholder={results.isLoading ? 'Загружаю…' : options.length ? 'Выберите менеджера' : 'Тест пока никому не назначен'}
          searchable searchPlaceholder="Поиск по имени или отделу" ariaLabel="Менеджер" className="min-h-11 w-full min-w-0" disabled={!options.length} />
      </label>
      {results.isError && <p className="text-[var(--color-negative)]">{(results.error as Error).message}</p>}
      {assignmentId ? <AnswersOf key={assignmentId} id={assignmentId} /> : options.length > 0 && (
        <p className="text-[var(--color-text-muted)]">Выберите менеджера — покажу его попытки и ответы по каждому вопросу. Можно и кликом по имени во вкладке «Результаты».</p>
      )}
    </div>
  );
}

function AnswersOf({ id }: { id: number }) {
  const qc = useQueryClient();
  const key = [...TESTS_KEY, 'answers', id];
  const q = useQuery({ queryKey: key, queryFn: () => getJson<AssignmentAnswersResponse>(`/api/tasker/tests/assignments/${id}`) });
  const [pick, setPick] = useState<number | null>(null);
  const [onlyBad, setOnlyBad] = useState(false);
  if (q.isLoading) return <p className="text-[var(--color-text-muted)]">Загружаю…</p>;
  if (q.isError) return <p className="text-[var(--color-negative)]">{(q.error as Error).message}</p>;
  const d = q.data!;
  const cur = d.attempts.find(a => a.attempt.id === pick) ?? d.attempts.find(a => a.isBest) ?? d.attempts[d.attempts.length - 1] ?? null;
  const count = (v: AnswerReviewItem['verdict']) => cur?.items.filter(x => x.verdict === v).length ?? 0;
  const items = (cur?.items ?? []).filter(x => !onlyBad || x.verdict !== 'correct');

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-[var(--color-text-muted)]">
        <span className={`rounded px-1.5 py-0.5 text-[12px] font-medium ${STATE_CLS[d.row.state]}`}>{STATE_LABEL[d.row.state]}</span>
        <span>{d.row.departmentName ?? '—'}</span>
        <span>назначен {fmtDay(d.row.assignedAt)}, до {fmtDay(d.row.dueAt)}</span>
        {d.row.best && <span>засчитано {fmtScore(d.row.best.scorePercent)}</span>}
      </div>

      <TaskBlock d={d} onDone={r => { qc.setQueryData(key, r); qc.invalidateQueries({ queryKey: [...TESTS_KEY, 'results'] }); }} />

      {d.inProgress && <p className="text-[13px] text-[var(--color-accent)]">Сейчас идёт попытка — её ответы появятся после отправки.</p>}
      {!d.attempts.length ? <p className="text-[var(--color-text-muted)]">Менеджер ещё не отправил ни одной попытки.</p> : (
        <>
          {d.attempts.length > 1 && (
            <div role="tablist" aria-label="Попытки" className="flex min-w-0 flex-wrap gap-1.5">
              {d.attempts.map((a, i) => {
                const on = a.attempt.id === cur?.attempt.id;
                return (
                  <button key={a.attempt.id} type="button" role="tab" aria-selected={on} onClick={() => setPick(a.attempt.id)}
                    className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 text-[13px] tabular-nums ${on ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/10 font-medium' : 'border-[var(--color-border)] hover:bg-[var(--color-bg-hover)]'}`}>
                    Попытка {i + 1} · <span className={a.attempt.passed ? 'text-[var(--color-positive)]' : 'text-[var(--color-negative)]'}>{fmtScore(a.attempt.scorePercent)}</span>
                    {a.isBest && <span className="rounded bg-[var(--color-accent)]/15 px-1 text-[11px] text-[var(--color-accent)]">лучшая</span>}
                  </button>
                );
              })}
            </div>
          )}
          {cur && (
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
              <span className="font-medium">{fmtScore(cur.attempt.scorePercent)} — {cur.attempt.passed ? 'сдан' : 'не сдан'}</span>
              <span className="text-[var(--color-positive)]">верно {count('correct')}</span>
              <span className="text-[var(--color-negative)]">ошибок {count('wrong')}</span>
              <span className="text-[var(--color-text-secondary)]">без ответа {count('empty')}</span>
              {cur.attempt.submittedAt && <span className="text-[var(--color-text-muted)]">{fmtDayTime(cur.attempt.submittedAt)}{cur.attempt.autoSubmitted ? ' · вышло время' : ''}</span>}
              <label className="inline-flex min-h-11 items-center gap-2 sm:ml-auto">
                <input type="checkbox" checked={onlyBad} onChange={e => setOnlyBad(e.target.checked)} className="size-4 accent-[var(--color-accent)]" />
                только ошибки и без ответа
              </label>
            </div>
          )}
          {items.length === 0 ? <p className="text-[var(--color-text-muted)]">{onlyBad ? 'Ошибок нет — всё верно.' : 'Вопросов нет.'}</p> : (
            <ol className="flex min-w-0 flex-col gap-2">
              {items.map(x => <Question key={x.questionId} x={x} />)}
            </ol>
          )}
        </>
      )}
    </div>
  );
}

function TaskBlock({ d, onDone }: { d: AssignmentAnswersResponse; onDone: (r: AssignmentAnswersResponse) => void }) {
  const { isBitrixIframe } = useAppMode();
  const [err, setErr] = useState<string | null>(null);
  const mut = useMutation({
    mutationFn: () => acceptTestTask(d.row.id),
    onMutate: () => setErr(null),
    onSuccess: onDone,
    onError: (e: Error) => setErr(e.message), // ошибка — здесь же, в окне, не тостом
  });
  const t = d.task;
  return (
    <section className="flex min-w-0 flex-col gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 py-2.5">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="flex min-w-0 flex-1 items-center gap-1.5 font-medium">
          {t.status === 5 && <CheckCircle2 size={16} className="shrink-0 text-[var(--color-positive)]" aria-hidden />}
          <span className="min-w-0 break-words">{t.statusText}</span>
        </span>
        {t.url && (
          <a href={t.url} target={isBitrixIframe ? '_top' : '_blank'} rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-[13px] text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]">
            <ExternalLink size={14} aria-hidden /> Задача
          </a>
        )}
        {t.canAccept && (
          <button type="button" disabled={mut.isPending} onClick={() => mut.mutate()} className={`${BTN_PRIMARY} w-full sm:w-auto`}>
            {mut.isPending ? 'Принимаю…' : 'Принять'}
          </button>
        )}
      </div>
      {t.hint && <p className="text-[12.5px] text-[var(--color-text-muted)]">{t.hint}</p>}
      {err && <p role="alert" className="text-[13px] text-[var(--color-negative)]">{err}</p>}
    </section>
  );
}

function Question({ x }: { x: AnswerReviewItem }) {
  const v = VERDICT[x.verdict];
  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-xl border border-[var(--color-border)] px-3 py-2.5">
      <div className="flex min-w-0 items-start gap-2">
        <span className="min-w-0 flex-1 break-words font-medium">{x.n}. {x.text}</span>
        <span className={`shrink-0 rounded px-1.5 py-0.5 text-[12px] font-medium ${v.cls}`}>{v.label}</span>
      </div>
      {x.imageUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={x.imageUrl} alt="" loading="lazy" className="max-h-60 max-w-full self-start rounded-lg border border-[var(--color-border)] object-contain" />
      )}
      <ul className="flex min-w-0 flex-col gap-1">
        {x.options.map(o => {
          const cls = o.chosen && o.correct ? 'border-[var(--color-positive)] bg-[var(--color-positive)]/10'
            : o.chosen ? 'border-[var(--color-negative)] bg-[var(--color-negative)]/10'
            : o.correct ? 'border-dashed border-[var(--color-positive)]'
            : 'border-transparent';
          return (
            <li key={o.id} className={`flex min-w-0 items-start gap-2 rounded-lg border px-2 py-1.5 ${cls}`}>
              <span className="mt-0.5 shrink-0" aria-hidden>
                {o.chosen ? (o.correct ? <Check size={15} className="text-[var(--color-positive)]" /> : <X size={15} className="text-[var(--color-negative)]" />)
                  : <span className="inline-block size-[15px]" />}
              </span>
              <span className="min-w-0 flex-1 break-words">{o.text}</span>
              <span className="flex shrink-0 flex-col items-end text-[11.5px] leading-tight">
                {o.chosen && <span className={o.correct ? 'text-[var(--color-positive)]' : 'text-[var(--color-negative)]'}>выбрал</span>}
                {o.correct && <span className="text-[var(--color-positive)]">верный</span>}
              </span>
            </li>
          );
        })}
      </ul>
      {x.verdict === 'empty' && <p className="text-[12.5px] text-[var(--color-text-secondary)]">Менеджер не выбрал ни одного варианта{x.kind === 'multi' ? ' (вопрос с несколькими ответами)' : ''}.</p>}
      {x.explanation && <p className="whitespace-pre-wrap break-words text-[12.5px] text-[var(--color-text-muted)]">Пояснение: {x.explanation}</p>}
    </li>
  );
}

'use client';
// Ответы по тесту в окне задачи «Теория» (собрание 14.12: «где вот ответы… чтобы визуально было хотя бы понятно»).
// Тест занятия этой задачи (назначение с тем же training_event_id): сколько верно и на каких вопросах ошибка — тот же
// API, что у вкладки «Ответы» окна теста (/api/tasker/tests/assignments/:id), права те же (тренер / РОП своему).
import { useQuery } from '@tanstack/react-query';
import type { AnswerReviewItem, AssignmentAnswersResponse, ManagerTestsResponse, TestAssignmentRow } from '../types';
import { TESTS_KEY, getJson } from './api';
import { STATE_CLS, STATE_LABEL, fmtScore } from './format';

const DOT: Record<AnswerReviewItem['verdict'], string> = {
  correct: 'bg-[var(--color-positive)] text-[var(--color-text-inverse)]',
  wrong: 'bg-[var(--color-negative)] text-[var(--color-text-inverse)]',
  empty: 'bg-[var(--color-bg-hover)] text-[var(--color-text-secondary)] ring-1 ring-[var(--color-border-strong)]',
};
const VERDICT_TEXT: Record<AnswerReviewItem['verdict'], string> = { correct: 'верно', wrong: 'ошибка', empty: 'без ответа' };

export function TaskTestAnswers({ managerId, trainingEventId, headClass = '' }: { managerId: number; trainingEventId: number | null; headClass?: string }) {
  const q = useQuery({
    queryKey: [...TESTS_KEY, 'manager', String(managerId)],
    queryFn: () => getJson<ManagerTestsResponse>(`/api/tasker/tests/manager?managerId=${managerId}`),
    enabled: trainingEventId != null,
    retry: false,
    staleTime: 60_000,
  });
  if (trainingEventId == null || !q.data) return null;
  const rows = q.data.rows.filter(r => r.trainingEventId === trainingEventId);
  if (!rows.length) return null;
  return (
    <section aria-label="Тест по занятию" className="flex min-w-0 flex-col">
      <h3 className={headClass}>Тест по занятию</h3>
      <div className="flex min-w-0 flex-col gap-2">
        {rows.map(r => <OneTest key={r.id} row={r} />)}
      </div>
    </section>
  );
}

function OneTest({ row }: { row: TestAssignmentRow }) {
  const best = row.best;
  const q = useQuery({
    queryKey: [...TESTS_KEY, 'answers', row.id],
    queryFn: () => getJson<AssignmentAnswersResponse>(`/api/tasker/tests/assignments/${row.id}`),
    enabled: !!best,
    retry: false,
    staleTime: 60_000,
  });
  const cur = q.data?.attempts.find(a => a.isBest) ?? q.data?.attempts[q.data.attempts.length - 1] ?? null;
  const bad = (cur?.items ?? []).filter(x => x.verdict !== 'correct');
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-[var(--color-border)] p-3 text-[13px]">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <b className="min-w-0 break-words">{row.testTitle}</b>
        <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${STATE_CLS[row.state]}`}>{STATE_LABEL[row.state]}</span>
      </div>
      {best ? (
        <p className="text-[14px]">
          Верно <b className="tabular-nums">{best.correct ?? '—'} из {best.total ?? '—'}</b>
          <span className="text-[var(--color-text-muted)]"> · {fmtScore(best.scorePercent)}{row.attempts.length > 1 ? ` · лучшая из ${row.attempts.filter(a => a.submittedAt).length} попыток` : ''}</span>
        </p>
      ) : (
        <p className="text-[var(--color-text-muted)]">Тест ещё не сдан.</p>
      )}
      {q.isLoading && best && <p className="text-[12px] text-[var(--color-text-muted)]">Загружаю ответы…</p>}
      {q.isError && <p className="text-[12px] text-[var(--color-negative)]">{(q.error as Error).message}</p>}
      {cur && (
        <>
          {/* Полоска вопросов: зелёный — верно, красный — ошибка, серый — без ответа. */}
          <ol className="flex min-w-0 flex-wrap gap-1" aria-label="Ответы по вопросам">
            {cur.items.map(x => (
              <li key={x.questionId} title={`Вопрос ${x.n}: ${VERDICT_TEXT[x.verdict]}`}
                className={`inline-flex h-7 min-w-7 items-center justify-center rounded-md px-1 text-[12px] font-semibold tabular-nums ${DOT[x.verdict]}`}>
                {x.n}<span className="sr-only"> — {VERDICT_TEXT[x.verdict]}</span>
              </li>
            ))}
          </ol>
          {bad.length > 0 ? (
            <ul className="flex min-w-0 flex-col gap-1.5">
              {bad.map(x => {
                const chosen = x.options.filter(o => o.chosen).map(o => o.text);
                const right = x.options.filter(o => o.correct).map(o => o.text);
                return (
                  <li key={x.questionId} className="flex min-w-0 flex-col gap-0.5 border-l-2 border-[var(--color-negative)] pl-2">
                    <span className="break-words"><b className="tabular-nums">{x.n}.</b> {x.text}</span>
                    <span className="break-words text-[12px] text-[var(--color-negative)]">
                      {x.verdict === 'empty' ? 'без ответа' : `ответил: ${chosen.join('; ') || '—'}`}
                    </span>
                    {right.length > 0 && <span className="break-words text-[12px] text-[var(--color-positive)]">верно: {right.join('; ')}</span>}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-[12px] text-[var(--color-positive)]">Ошибок нет.</p>
          )}
        </>
      )}
    </div>
  );
}

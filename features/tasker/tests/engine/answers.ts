// Ответы менеджера по вопросам и состояние задачи «Пройти тест» для окна результатов (просьба РОПа 09.12:
// «посмотреть, на какие вопросы менеджер не ответил» + «принимать задачу по тесту»). Чистые правила без БД и
// Битрикса — их проверяет npm run test:tasker; файл без server-only.
import type { AnswerReviewItem, AssignmentState, AssignmentTaskInfo, TestAssignmentRow, TestQuestion } from '../types';

/** Попытка как разбор: вопросы в том порядке, что видел менеджер, варианты — в его порядке, что выбрал и что верно. */
export function reviewItems(
  attempt: { question_order: { q: string; o: string[] }[]; answers: Record<string, string[]> | null; wrong_question_ids: string[] | null },
  questions: TestQuestion[], withExplanation: boolean,
): AnswerReviewItem[] {
  const byId = new Map(questions.map(q => [q.id, q]));
  const wrong = new Set(attempt.wrong_question_ids ?? []);
  const answers = attempt.answers ?? {};
  const out: AnswerReviewItem[] = [];
  attempt.question_order.forEach((o, i) => {
    const q = byId.get(o.q);
    if (!q) return;
    const chosen = new Set(answers[q.id] ?? []);
    const opts = new Map(q.options.map(x => [x.id, x]));
    // Порядок менеджера; вариант, которого в его раскладе не было (правка версии), — в конец.
    const order = [...o.o.filter(id => opts.has(id)), ...q.options.map(x => x.id).filter(id => !o.o.includes(id))];
    out.push({
      n: i + 1, questionId: q.id, kind: q.kind, text: q.text, imageUrl: q.imageUrl,
      explanation: withExplanation ? q.explanation || null : null,
      verdict: chosen.size === 0 ? 'empty' : wrong.has(q.id) ? 'wrong' : 'correct',
      options: order.map(id => { const x = opts.get(id)!; return { id, text: x.text, correct: x.correct, chosen: chosen.has(id) }; }),
    });
  });
  return out;
}

/** Статусы задачи Битрикса: 1 новая, 2 ждёт выполнения, 3 выполняется, 4 ждёт контроля, 5 завершена, 6 отложена, 7 отклонена. */
const STATUS_TEXT: Record<number, string> = {
  1: 'новая', 2: 'ждёт выполнения', 3: 'выполняется', 4: 'ждёт контроля', 5: 'завершена', 6: 'отложена', 7: 'отклонена',
};

/**
 * Что показать про задачу и есть ли что принимать. Задачи по тестам ставятся без контроля постановщика
 * (TASK_CONTROL = N, bxTask.ts) и закрываются сами, когда тест сдан или попытки кончились — тогда принимать нечего.
 * «Принять» — когда задача ждёт контроля (4: её завершили вручную при включённом контроле) или ещё открыта, а
 * результат уже есть (не сдал, но попытки остались / автозакрытие не дошло до Битрикса) и сейчас никто не проходит.
 */
export function taskInfo(input: {
  taskId: number | null; url: string | null; status: number | null; closedAt: string | null; readError?: string | null;
  submitted: number; inProgress: boolean; cancelled: boolean;
}): AssignmentTaskInfo {
  const { taskId, url, status } = input;
  if (!taskId) return { taskId: null, url: null, status: null, statusText: 'Задача в Битриксе не поставлена', canAccept: false, hint: null };
  if (input.readError || !status) {
    return { taskId, url, status: null, statusText: 'Статус задачи сейчас не прочитать', canAccept: false, hint: input.readError ?? null };
  }
  const statusText = `Задача ${STATUS_TEXT[status] ?? `в статусе ${status}`}${(status === 5 || status === 7) && input.closedAt ? ` ${fmt(input.closedAt)}` : ''}`;
  if (status === 5 || status === 7) return { taskId, url, status, statusText, canAccept: false, hint: status === 5 ? 'Закрылась сама, когда тест был сдан или кончились попытки.' : null };
  if (input.cancelled) return { taskId, url, status, statusText, canAccept: false, hint: 'Назначение снято.' };
  if (status === 4) return { taskId, url, status, statusText, canAccept: true, hint: 'Менеджер завершил задачу — примите её.' };
  if (input.inProgress) return { taskId, url, status, statusText, canAccept: false, hint: 'Менеджер сейчас проходит тест — принять можно после отправки.' };
  if (!input.submitted) return { taskId, url, status, statusText, canAccept: false, hint: 'Менеджер ещё не проходил тест.' };
  return { taskId, url, status, statusText, canAccept: true, hint: 'Результат есть, а задача открыта: примите её — задача закроется от вашего имени.' };
}

const fmt = (iso: string) => new Date(iso).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/**
 * Порядок «Кто проходит» (просьба владельца 16.12: не сдавшие сверху, сдавшие внизу). Сверху — кому нужно внимание РОПа:
 * не сдал (разобрать ошибки, решить про пересдачу) → просрочен (не прошёл к сроку) → проходит сейчас → назначен, срок
 * не вышел → сдал → снят. Внутри: не сдавшие — от худшего балла; проходящие/назначенные/просроченные — по сроку (ближе
 * выше); сдавшие — свежие сдачи выше. Ничья — по имени.
 */
const STATE_ORDER: Record<AssignmentState, number> = { failed: 0, overdue: 1, in_progress: 2, assigned: 3, passed: 4, cancelled: 5 };
type OrderRow = Pick<TestAssignmentRow, 'state' | 'dueAt' | 'best'> & { manager: { name: string } };
export function sortResultRows<T extends OrderRow>(rows: T[]): T[] {
  const t = (iso: string | null | undefined) => (iso ? Date.parse(iso) : 0);
  return [...rows].sort((a, b) => {
    const g = STATE_ORDER[a.state] - STATE_ORDER[b.state];
    if (g) return g;
    let d = 0;
    if (a.state === 'failed') d = (a.best?.scorePercent ?? 0) - (b.best?.scorePercent ?? 0);
    else if (a.state === 'passed') d = t(b.best?.submittedAt) - t(a.best?.submittedAt);
    else d = t(a.dueAt) - t(b.dueAt);
    return d || a.manager.name.localeCompare(b.manager.name, 'ru');
  });
}

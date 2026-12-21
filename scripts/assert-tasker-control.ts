// Задачник: переносы срока (собрание 03.12 п.3) — рабочие дни и даты истории Битрикса.
// npm run test:tasker
import assert from 'node:assert/strict';
import { bxHistoryDate, workDaysBetween } from '../features/tasker/engine/deadlineMath';
import { TASKER_POSTPONE_PLATE_WORKDAYS, type TaskerTask } from '../features/tasker/types';
import { canRestoreRopOf, canReviewOf, executorOnlyOf, practiceOnManager, submitsForReview } from '../features/tasker/engine/control';
import { attemptsUsedText, bestOf, limitOf, mayStartAnother, UNTIL_PASSED } from '../features/tasker/tests/engine/attempts';
import { reviewItems, sortResultRows, taskInfo } from '../features/tasker/tests/engine/answers';
import { boardColumn, dayColumn, executorOnly, moveTargets, statusLockReason } from '../features/tasker/ui/shared/format';

const msk = (ymd: string, hm = '19:00') => new Date(Date.parse(`${ymd}T${hm}:00+03:00`)).toISOString();

// Задача 182223: поставлена 27.11 (пт) со сроком в тот же день, 01.12 срок перенесли на 09.12 (ср) — +8 рабочих дней.
assert.equal(workDaysBetween(msk('2026-11-27'), msk('2026-12-09')), 8);
assert.ok(workDaysBetween(msk('2026-11-27'), msk('2026-12-09')) > TASKER_POSTPONE_PLATE_WORKDAYS);
// пт → пн: выходные не считаются
assert.equal(workDaysBetween(msk('2026-12-04'), msk('2026-12-07')), 1);
// тот же день, другое время — 0
assert.equal(workDaysBetween(msk('2026-12-04', '10:00'), msk('2026-12-04', '18:00')), 0);
// перенос раньше — отрицательный
assert.equal(workDaysBetween(msk('2026-12-09'), msk('2026-11-27')), -8);
// граница суток по МСК, а не UTC: 23:30 МСК 04.12 = 20:30 UTC — всё ещё пятница
assert.equal(workDaysBetween(msk('2026-12-03', '23:30'), msk('2026-12-04', '23:30')), 1);
// ровно 3 рабочих дня — без плашки (плашка — «больше 3»)
assert.equal(workDaysBetween(msk('2026-12-01'), msk('2026-12-04')), 3);

// История Битрикса: unix-секунды строкой/числом, дата строкой, пусто
assert.equal(bxHistoryDate('1765296000'), new Date(1765296000 * 1000).toISOString());
assert.equal(bxHistoryDate(1765296000), new Date(1765296000 * 1000).toISOString());
assert.equal(bxHistoryDate('2026-12-09T19:00:00+03:00'), msk('2026-12-09'));
assert.equal(bxHistoryDate(''), null);
assert.equal(bxHistoryDate(null), null);
assert.equal(bxHistoryDate('мусор'), null);

// ── «Закрывает только РОП» (правка РОПов 07.12) ─────────────────────────────────────────────────────────
const row = (o: Partial<Parameters<typeof submitsForReview>[0]>) => ({
  kind: 'practice' as const, task_control: false, executor_bitrix_id: '10', creator_bitrix_id: '20', manager_bitrix_id: '10', ...o,
});
// Сделка: менеджер-исполнитель сдаёт на проверку; РОП-постановщик — нет (он закрывает).
assert.equal(submitsForReview(row({ kind: 'deal' }), '10'), true);
assert.equal(submitsForReview(row({ kind: 'deal' }), '20'), false);
// Старая задача (бэкфилл 279): исполнитель — менеджер, контроля нет — всё равно сдаёт на проверку, не закрывает.
assert.equal(submitsForReview(row({}), '10'), true);
// «Практика»: исполнитель РОП (30), постановщик директор (20) — с контролем сдаёт; без контроля (старые) — закрывает сам.
assert.equal(submitsForReview(row({ executor_bitrix_id: '30', task_control: true }), '30'), true);
assert.equal(submitsForReview(row({ executor_bitrix_id: '30' }), '30'), false);
// Исполнитель = постановщик: Битрикс закрывает без контроля — сдавать некому.
assert.equal(submitsForReview(row({ executor_bitrix_id: '20', task_control: true }), '20'), false);
// Не исполнитель / без Bitrix ID — нет.
assert.equal(submitsForReview(row({ kind: 'deal' }), null), false);

// «На доработку»: вернули — колонка «На доработку» (и на доске «по дням»); сдали заново — «Ждёт контроля».
const tk = (o: Partial<TaskerTask>) => ({ status: 'in_progress', verdict: null, bitrixTaskId: 1, canChangeStatus: true, deadline: msk('2099-01-01'),
  slotStart: null, returnedAt: msk('2026-12-07', '10:00'), ...o }) as TaskerTask;
assert.equal(boardColumn(tk({})), 'rework');
assert.equal(boardColumn(tk({ status: 'new' })), 'rework');
assert.equal(boardColumn(tk({ status: 'review' })), 'review');
assert.equal(boardColumn(tk({ returnedAt: null })), 'in_progress');
assert.equal(dayColumn(tk({})), 'd_rework');
assert.equal(dayColumn(tk({ status: 'review' })), 'd_review');
assert.deepEqual(moveTargets(tk({})), ['done']);
assert.deepEqual(moveTargets(tk({ status: 'new' })), ['in_progress', 'done']);

console.log('assert-tasker-control: OK');

// ── Попытки теста (миграция 319) ──
{
  // 3 попытки, не сдал: 0,1,2 использовано — можно; 3 — нельзя
  assert.equal(mayStartAnother(0, 3, 0, false), true);
  assert.equal(mayStartAnother(2, 3, 0, false), true);
  assert.equal(mayStartAnother(3, 3, 0, false), false);
  // сдал со 2-й — свои попытки кончились
  assert.equal(mayStartAnother(2, 3, 0, true), false);
  // по умолчанию одна попытка
  assert.equal(mayStartAnother(1, 1, 0, false), false);
  // тренер разрешил пересдачу сверх своих — доступна, даже если уже сдал
  assert.equal(mayStartAnother(1, 1, 1, true), true);
  assert.equal(mayStartAnother(2, 1, 1, true), false);
  // «До сдачи» (322): пока не сдал — сколько угодно, после сдачи — стоп; пересдачи тренера не нужны
  assert.equal(mayStartAnother(0, UNTIL_PASSED, 0, false), true);
  assert.equal(mayStartAnother(17, UNTIL_PASSED, 0, false), true);
  assert.equal(mayStartAnother(3, UNTIL_PASSED, 0, true), false);
  assert.equal(mayStartAnother(3, UNTIL_PASSED, 2, true), false);
  assert.equal(limitOf(UNTIL_PASSED, 0), 0);
  assert.equal(limitOf(3, 1), 4);
  assert.equal(attemptsUsedText(2, 3), 'попыток 2 из 3');
  assert.equal(attemptsUsedText(4, 0), 'попыток 4 · пересдача до сдачи');
  assert.equal(attemptsUsedText(0, 0), 'пересдача до сдачи');
  // лучшая: сданная выше несданной с большим баллом, при равенстве — более ранняя
  const a = (id: number, passed: boolean, score: number) => ({ id, passed, score_percent: score });
  assert.equal(bestOf([a(1, false, 70), a(2, true, 60), a(3, false, 90)])?.id, 2);
  assert.equal(bestOf([a(1, false, 40), a(2, false, 55)])?.id, 2);
  assert.equal(bestOf([a(1, true, 80), a(2, true, 80)])?.id, 1);
  assert.equal(bestOf([]), null);
  console.log('tasker tests attempts: ok');
}

// ── «Практика»: исполнитель РОП, принимает директор (собрание 07.12 п.1) ──
{
  const base = {
    kind: 'practice' as const, task_control: true, manager_bitrix_id: '50', rop_bitrix_id: '20', director_bitrix_id: '1',
    executor_bitrix_id: '20', creator_bitrix_id: '1', creator_user_id: 'u-dir', bitrix_status: 4, verdict: null,
  };
  const v = (bitrixId: string, userId = 'u-' + bitrixId, canManage = true) => ({ bitrixId, userId, canManage });
  // РОП — исполнитель: свою сдачу не принимает; директор-постановщик — принимает; менеджер — нет
  assert.equal(canReviewOf(base, v('20')), false);
  assert.equal(canReviewOf(base, v('1', 'u-dir')), true);
  assert.equal(canReviewOf(base, v('50')), false);
  // практику, поставленную другим РОПом (исполнитель — директор), РОП менеджера не принимает: только директор/постановщик
  const other = { ...base, executor_bitrix_id: '30', creator_bitrix_id: '30', creator_user_id: 'u-30' };
  assert.equal(canReviewOf(other, v('20')), false);
  assert.equal(canReviewOf(other, v('1')), true);
  // задача по сделке — РОП менеджера принимает, как раньше
  assert.equal(canReviewOf({ ...base, kind: 'deal', executor_bitrix_id: '50', creator_bitrix_id: '30', creator_user_id: 'u-30' }, v('20')), true);
  // практика на менеджере: в Монолитике или в Битриксе
  assert.equal(practiceOnManager(base), false);
  assert.equal(practiceOnManager({ ...base, executor_bitrix_id: '50' }), true);
  assert.equal(practiceOnManager({ ...base, bitrix_responsible_id: '50' }), true);
  // в Битриксе уже РОП (случай Черникова/Новикова) — Битрикс главнее, плашки нет (синк поправит «Ведёт»)
  assert.equal(practiceOnManager({ ...base, executor_bitrix_id: '50', bitrix_responsible_id: '20' }), false);
  // закрытая / без РОПа — не трогаем
  assert.equal(practiceOnManager({ ...base, executor_bitrix_id: '50', bitrix_status: 5 }), false);
  assert.equal(practiceOnManager({ ...base, executor_bitrix_id: '50', rop_bitrix_id: null }), false);
  // «Вернуть РОПа»: РОП/директор — да, менеджер — нет
  const onMgr = { ...base, executor_bitrix_id: '50' };
  assert.equal(canRestoreRopOf(onMgr, v('20')), true);
  assert.equal(canRestoreRopOf(onMgr, v('50')), false);
  console.log('tasker practice executor: ok');
}

// ── Ответы менеджера и приёмка задачи теста (окно результатов, 09.12) ──
{
  const qs = [
    { id: 'q1', kind: 'single' as const, text: 'A?', imageUrl: null, explanation: 'потому что', options: [{ id: 'a', text: 'да', correct: true }, { id: 'b', text: 'нет', correct: false }] },
    { id: 'q2', kind: 'multi' as const, text: 'B?', imageUrl: null, explanation: '', options: [{ id: 'c', text: '1', correct: true }, { id: 'd', text: '2', correct: true }] },
    { id: 'q3', kind: 'single' as const, text: 'C?', imageUrl: null, explanation: '', options: [{ id: 'e', text: 'x', correct: true }, { id: 'f', text: 'y', correct: false }] },
  ];
  const att = { question_order: [{ q: 'q3', o: ['f', 'e'] }, { q: 'q1', o: ['b', 'a'] }, { q: 'q2', o: ['d', 'c'] }], answers: { q1: ['a'], q3: ['f'] }, wrong_question_ids: ['q3', 'q2'] };
  const r = reviewItems(att, qs, false);
  // порядок вопросов и вариантов — как видел менеджер
  assert.deepEqual(r.map(x => [x.n, x.questionId, x.verdict]), [[1, 'q3', 'wrong'], [2, 'q1', 'correct'], [3, 'q2', 'empty']]);
  assert.deepEqual(r[0].options.map(o => [o.id, o.chosen, o.correct]), [['f', true, false], ['e', false, true]]);
  assert.equal(r[1].explanation, null); // пояснение — только тренеру
  assert.equal(reviewItems(att, qs, true)[1].explanation, 'потому что');
  // задача: закрыта / нет результата / ждёт контроля / открыта с результатом / проходит сейчас
  const base = { taskId: 7, url: null, closedAt: null, submitted: 1, inProgress: false, cancelled: false };
  assert.equal(taskInfo({ ...base, status: 5 }).canAccept, false);
  assert.equal(taskInfo({ ...base, status: 2, submitted: 0 }).canAccept, false);
  assert.equal(taskInfo({ ...base, status: 4 }).canAccept, true);
  assert.equal(taskInfo({ ...base, status: 2 }).canAccept, true);
  assert.equal(taskInfo({ ...base, status: 3, inProgress: true }).canAccept, false);
  assert.equal(taskInfo({ ...base, status: 2, cancelled: true }).canAccept, false);
  assert.equal(taskInfo({ ...base, taskId: null, status: null }).canAccept, false);
  assert.equal(taskInfo({ ...base, status: null, readError: 'нет связи' }).canAccept, false);
  console.log('tasker test answers: ok');
}

// ── Порядок «Кто проходит» (16.12): не сдал → просрочен → проходит → назначен → сдал → снят ──
{
  const r = (name: string, state: 'failed' | 'overdue' | 'in_progress' | 'assigned' | 'passed' | 'cancelled', score: number | null, at = '2026-12-10T10:00:00Z', due = '2026-12-20T20:59:00Z') =>
    ({ manager: { name }, state, dueAt: due, best: score == null ? null : { scorePercent: score, submittedAt: at } as never });
  const out = sortResultRows([
    r('Сдал-старый', 'passed', 100, '2026-12-01T10:00:00Z'), r('Светлана', 'failed', 78), r('Снят', 'cancelled', null),
    r('Назначен', 'assigned', null), r('Сдал-свежий', 'passed', 90, '2026-12-15T10:00:00Z'), r('Хуже', 'failed', 40),
    r('Проходит', 'in_progress', null), r('Просрочен', 'overdue', null, undefined, '2026-12-01T20:59:00Z'),
  ]).map(x => x.manager.name);
  assert.deepEqual(out, ['Хуже', 'Светлана', 'Просрочен', 'Проходит', 'Назначен', 'Сдал-свежий', 'Сдал-старый', 'Снят']);
  console.log('tasker test results order: ok');
}

// ── Работа исполнителя — только у него (Попов 21.12, задача РОПу 412: «Писать отчёт должен РОП. Я принимаю») ──
{
  const r = (o: Partial<Parameters<typeof executorOnlyOf>[0]>) => ({
    kind: 'rop' as const, task_control: true, executor_bitrix_id: '1988', creator_bitrix_id: '1906', manager_bitrix_id: '1988', ...o,
  });
  // «Задача РОПу» Попов → Новиков: сдаёт и пишет отчёт только Новиков (и без флага контроля — тоже).
  assert.equal(executorOnlyOf(r({})), true);
  assert.equal(executorOnlyOf(r({ task_control: false })), true);
  // «Практика» с контролем (директор → РОП) — так же; без контроля (старый бэкфилл) — по-старому.
  assert.equal(executorOnlyOf(r({ kind: 'practice', manager_bitrix_id: '10' })), true);
  assert.equal(executorOnlyOf(r({ kind: 'practice', task_control: false, manager_bitrix_id: '10' })), false);
  // По сделке РОП может завершить сам (02.12) — правило не трогает.
  assert.equal(executorOnlyOf(r({ kind: 'deal', manager_bitrix_id: '10', executor_bitrix_id: '10' })), false);
  // Исполнитель он же постановщик — некого ждать.
  assert.equal(executorOnlyOf(r({ creator_bitrix_id: '1988' })), false);
  assert.equal(executorOnlyOf(r({ executor_bitrix_id: null })), false);

  // Клиент: тот же признак, у постановщика (canChangeStatus=false с сервера) — ни перетаскивания, ни «Завершить».
  const p = (id: number, name: string) => ({ id, name });
  const t = tk({ kind: 'rop', taskControl: true, assignee: p(1988, 'Новиков Дмитрий'), creator: p(1906, 'Попов Дмитрий'), canChangeStatus: false });
  assert.equal(executorOnly(t), true);
  assert.deepEqual(moveTargets(t), []);
  assert.match(statusLockReason(t) ?? '', /^В работе у Новиков Дмитрий\. Сдаёт задачу и пишет отчёт исполнитель/);
  assert.equal(executorOnly(tk({ kind: 'deal', taskControl: true, assignee: p(10, 'М'), creator: p(20, 'Р') })), false);
  console.log('tasker test executor-only: ok');
}

// Задачник: опрос после планёрки (ТЗ tz/2026-11-30_tasker.md п.8) — рейтинг, стоп-ответы, «красный флаг», расхождение
// ответов, выбор респондентов, проверка шаблона. Чистые функции, без БД.
// npm run test:meeting-polls
import assert from 'node:assert/strict';
import { discrepantQuestions, occurrenceRating, organizerStats, pollSummary, respondentScore } from '../features/tasker/meetings/polls/rating';
import {
  isWorkTime, nextStep, normalizeTemplate, parsePollParams, pickRespondents, pollDueAt, pollParams, renderQuestion, seededRandom,
} from '../features/tasker/meetings/polls/template';
import type { PollAnswer, PollQuestion } from '../features/tasker/meetings/polls/types';

// Шаблон «Планёрка» — как сид миграции 307.
const Q: PollQuestion[] = [
  { id: 'q1', text: 'Была ли сегодня {собрание} в {время}?', type: 'buttons', weight: 1, options: [
    { id: 'o1', label: 'Была', score: 'positive', stop: false, redFlag: false },
    { id: 'o2', label: 'Не было', score: 'negative', stop: true, redFlag: true },
    { id: 'o3', label: 'Меня не было', score: 'neutral', stop: true, redFlag: false }] },
  { id: 'q2', text: 'Сколько примерно шла?', type: 'buttons', weight: 1, options: [
    { id: 'o1', label: 'До 15 мин', score: 'positive', stop: false, redFlag: false },
    { id: 'o2', label: '15–30 мин', score: 'neutral', stop: false, redFlag: false },
    { id: 'o3', label: 'Дольше 30', score: 'negative', stop: false, redFlag: false }] },
  { id: 'q3', text: 'Было полезно?', type: 'buttons', weight: 1, options: [
    { id: 'o1', label: 'Да', score: 'positive', stop: false, redFlag: false },
    { id: 'o2', label: 'Так себе', score: 'neutral', stop: false, redFlag: false },
    { id: 'o3', label: 'Нет', score: 'negative', stop: false, redFlag: false }] },
  { id: 'q4', text: 'Кратко — что обсуждали?', type: 'text', weight: 1, options: [] },
];

/** Ответы респондента: номера вариантов по вопросам (1-based), 'skip' / текст — для текстового. */
function resp(...picks: (number | string)[]): { answers: PollAnswer[] } {
  return {
    answers: picks.map((p, i) => {
      const q = Q[i];
      if (q.type === 'text') {
        const skipped = p === 'skip';
        return { questionId: q.id, qIndex: i, questionText: q.text, type: 'text', weight: 1, optionId: null, label: null, score: null,
          stop: false, redFlag: false, text: skipped ? null : String(p), skipped };
      }
      const o = q.options[Number(p) - 1];
      return { questionId: q.id, qIndex: i, questionText: q.text, type: 'buttons', weight: q.weight, optionId: o.id, label: o.label,
        score: o.score, stop: o.stop, redFlag: o.redFlag, text: null, skipped: false };
    }),
  };
}
const none = { answers: [] as PollAnswer[] };

// ── respondentScore: 🟢 1, ⚪ 0.5, 🔴 0, взвешенно; текст не входит ─────────────────────────────────────────
assert.equal(respondentScore(resp(1, 1, 1, 'обсуждали план').answers), 100);
assert.equal(respondentScore(resp(1, 2, 3).answers), 50);              // (1 + .5 + 0) / 3
assert.equal(respondentScore(resp(1, 1, 2).answers), 83.3);
assert.equal(respondentScore([]), null);
assert.equal(respondentScore(resp(1, 1, 1, 'skip').answers.slice(3)), null); // только текст — не ответил по кнопкам
// вес: q3 весит 3 → (1 + 1 + 0*3) / 5 = 40 %
assert.equal(respondentScore(resp(1, 1, 3).answers.map(a => (a.questionId === 'q3' ? { ...a, weight: 3 } : a))), 40);

// ── светофор вхождения ───────────────────────────────────────────────────────────────────────────────────────
// 🟢 ≥ 75 %
let r = occurrenceRating(Q, [resp(1, 1, 1), resp(1, 1, 2), none]);
assert.equal(r.light, 'green');
assert.equal(r.answered, 2);
assert.equal(r.asked, 3);
// 🟡 40–75 %
r = occurrenceRating(Q, [resp(1, 2, 2), resp(1, 2, 2)]); // (1 + .5 + .5)/3 = 66.7
assert.equal(r.light, 'yellow');
// 🔴 < 40 %
r = occurrenceRating(Q, [resp(1, 3, 3), resp(1, 3, 3)]); // 33.3
assert.equal(r.light, 'red');
// ровно 75 % — уже 🟢, ровно 40 % — уже 🟡
assert.equal(occurrenceRating(Q, [resp(1, 1, 1), resp(1, 2, 3)]).score, 75);
assert.equal(occurrenceRating(Q, [resp(1, 1, 1), resp(1, 2, 3)]).light, 'green');
const forty = occurrenceRating(Q, [{ answers: resp(1, 1, 3).answers.map(a => (a.questionId === 'q3' ? { ...a, weight: 3 } : a)) }]);
assert.equal(forty.score, 40);
assert.equal(forty.light, 'yellow');
// ⚫ никто не ответил — нет данных, не красный
r = occurrenceRating(Q, [none, none]);
assert.equal(r.light, 'none');
assert.equal(r.score, null);
assert.equal(occurrenceRating(Q, []).reason, 'никого не спросили');
// только текст без кнопок — тоже «не ответил»
assert.equal(occurrenceRating(Q, [{ answers: resp(1, 1, 1, 'текст').answers.slice(3) }]).light, 'none');

// ── «красный флаг»: красное независимо от остального ──────────────────────────────────────────────────────────
r = occurrenceRating(Q, [resp(1, 1, 1), resp(1, 1, 1), resp(2)]); // двое — отлично, один — «Не было»
assert.equal(r.light, 'red');
assert.equal(r.redFlag, true);
assert.ok(r.score! > 60);

// ── «не был на собрании» (нейтральный стоп-ответ) — вне рейтинга и вне расхождения (правка 01.12) ────────────────
r = occurrenceRating(Q, [resp(1, 1, 1), resp(1, 1, 1), resp(3)]); // двое — отлично, один «Меня не было»
assert.deepEqual(discrepantQuestions(Q, [resp(1, 1, 1), resp(3)]), []); // «Была» + «Меня не было» — не расхождение
assert.equal(r.light, 'green');
assert.equal(r.score, 100);       // не 83 % (как было бы с его 50 %)
assert.equal(r.answered, 2);      // и не голос
assert.equal(r.absent, 1);
assert.equal(occurrenceRating(Q, [resp(1, 2, 2), resp(3)]).score, 66.7); // 66.7 и без «50 %» от отсутствовавшего
// все ответившие «не были» → ⚫ нет данных
r = occurrenceRating(Q, [resp(3), resp(3), none]);
assert.equal(r.light, 'none');
assert.equal(r.score, null);
assert.equal(r.absent, 2);
assert.equal(r.reason, 'ответившие не были на собрании');
// общее правило: нейтральный стоп на любом вопросе (не только первом) исключает респондента
const Qn: PollQuestion[] = [Q[0], { ...Q[1], options: Q[1].options.map(o => (o.score === 'neutral' ? { ...o, stop: true } : o)) }, Q[2], Q[3]];
const neutralStopLater = { answers: resp(1, 2).answers.map(a => (a.questionId === 'q2' ? { ...a, stop: true } : a)) };
assert.equal(respondentScore(neutralStopLater.answers), null);
assert.equal(occurrenceRating(Qn, [resp(1, 1, 1), neutralStopLater]).answered, 1);

// ── расхождение: положительный против отрицательного / флага на вопросе с флагом → 🟡 даже при высоком % ─────────
const Qd: PollQuestion[] = [{ ...Q[0], options: [...Q[0].options, { id: 'o4', label: 'Перенесли', score: 'negative', stop: false, redFlag: false }] }, Q[1], Q[2]];
const moved = { answers: [{ ...resp(1).answers[0], optionId: 'o4', label: 'Перенесли', score: 'negative' as const }, ...resp(1, 1, 1).answers.slice(1)] };
assert.deepEqual(discrepantQuestions(Qd, [resp(1, 1, 1), moved]), ['q1']);
r = occurrenceRating(Qd, [resp(1, 1, 1), resp(1, 1, 1), resp(1, 1, 1), moved]); // (100·3 + 66.7)/4 = 91.7, но расходятся
assert.equal(r.light, 'yellow');
assert.equal(r.discrepancies.length, 1);
// положительный против флага — расхождение (цвет всё равно 🔴 из-за флага)
assert.deepEqual(discrepantQuestions(Q, [resp(1, 1, 1), resp(2)]), ['q1']);
assert.equal(occurrenceRating(Q, [resp(1, 1, 1), resp(2)]).light, 'red');
// разные ответы на вопросе БЕЗ красного флага — не расхождение
assert.deepEqual(discrepantQuestions(Q, [resp(1, 1, 1), resp(1, 2, 1)]), []);
assert.equal(occurrenceRating(Q, [resp(1, 1, 1), resp(1, 1, 1), resp(1, 2, 1)]).light, 'green');

// ── стоп-ответы ──────────────────────────────────────────────────────────────────────────────────────────────
assert.deepEqual(nextStep(4, 0, Q[0].options[1]), { finished: true, status: 'stopped', next: 0 }); // «Не было»
assert.deepEqual(nextStep(4, 0, Q[0].options[2]), { finished: true, status: 'stopped', next: 0 }); // «Меня не было»
assert.deepEqual(nextStep(4, 0, Q[0].options[0]), { finished: false, status: 'active', next: 1 }); // «Была» → дальше
assert.deepEqual(nextStep(4, 3, null), { finished: true, status: 'done', next: 3 });              // последний (текст)
assert.deepEqual(nextStep(4, 2, Q[2].options[2]), { finished: false, status: 'active', next: 3 });
// стоп-ответ «Меня не было» (⚪) — респондент «не был на собрании», % нет
assert.equal(respondentScore(resp(3).answers), null);

// ── сводка «2 из 3: была, до 15 мин, полезно» ─────────────────────────────────────────────────────────────────
assert.equal(pollSummary(Q, [resp(1, 1, 1), resp(1, 1, 1), none]), '2 из 3 ответили: была, до 15 мин, да');
assert.equal(pollSummary(Q, [none]), '0 из 1: нет ответов');
assert.equal(pollSummary(Q, [resp(1, 1, 1), resp(1, 2, 1)]), '2 из 2 ответили: была, до 15 мин / 15–30 мин, да');
assert.equal(pollSummary(Q, [resp(1, 1, 1), resp(1, 1, 1), resp(3)]), '2 из 3 ответили, 1 не был на собрании: была, до 15 мин, да');
assert.equal(pollSummary(Q, [resp(3), resp(3)]), '0 из 2 ответили, 2 не были на собрании');

// ── доля 🟢 по организатору ─────────────────────────────────────────────────────────────────────────────────
const st = organizerStats([{ rating: { ...r, light: 'green' } }, { rating: { ...r, light: 'red' } }, { rating: { ...r, light: 'none' } }], 7);
assert.equal(st.total, 3);
assert.equal(st.none, 1);
assert.equal(st.greenPct, 50); // 1 из 2 с ответами
assert.equal(organizerStats([], 30).greenPct, null);

// ── выбор респондентов ───────────────────────────────────────────────────────────────────────────────────────
const cand = ['1', '2', '3', '4', '5', '6', '7'];
// организатор (1), РОП (2), тренер (3) — никогда
for (let seed = 1; seed < 50; seed++) {
  const p = pickRespondents({ candidates: cand, exclude: ['1', '2', '3'], lastAsked: new Map(), n: 3, random: seededRandom(seed) });
  assert.equal(p.length, 3);
  assert.equal(new Set(p).size, 3);
  for (const id of p) assert.ok(!['1', '2', '3'].includes(id));
}
// только менеджеры-продавцы, если список известен
assert.deepEqual(
  pickRespondents({ candidates: cand, exclude: [], onlyFrom: new Set(['6', '7', '99']), lastAsked: new Map(), n: 3, random: seededRandom(1) }).sort(),
  ['6', '7']);
// приоритет: никогда не спрошенные первыми, потом — кого спрашивали давнее
const last = new Map([['4', '2026-11-30T10:00:00Z'], ['5', '2026-11-20T10:00:00Z'], ['6', '2026-11-25T10:00:00Z']]);
for (let seed = 1; seed < 30; seed++) {
  const p = pickRespondents({ candidates: ['4', '5', '6', '7'], exclude: [], lastAsked: last, n: 2, random: seededRandom(seed) });
  assert.deepEqual(p, ['7', '5']); // 7 — ни разу, 5 — давнее всех
}
// внутри равных — случайно (за 40 запусков встречаются разные составы)
const seen = new Set<string>();
for (let seed = 1; seed <= 40; seed++) seen.add(pickRespondents({ candidates: cand, exclude: [], lastAsked: new Map(), n: 2, random: seededRandom(seed) }).sort().join(','));
assert.ok(seen.size > 5);
// кандидатов меньше n — сколько есть; n = 0 — никого
assert.equal(pickRespondents({ candidates: ['4'], exclude: [], lastAsked: new Map(), n: 3 }).length, 1);
assert.equal(pickRespondents({ candidates: cand, exclude: [], lastAsked: new Map(), n: 0 }).length, 0);
// дубли кандидатов не дают двух вопросов одному человеку
assert.deepEqual(pickRespondents({ candidates: ['4', '4', '4'], exclude: [], lastAsked: new Map(), n: 3 }), ['4']);

// ── шаблон: проверка формы, id, подстановки ─────────────────────────────────────────────────────────────────
const t = normalizeTemplate({ title: ' Планёрка ', respondents: 99, delayMin: -5, questions: Q.map(q => ({ ...q, id: undefined, options: q.options.map(o => ({ ...o, id: undefined })) })) });
assert.equal(t.title, 'Планёрка');
assert.equal(t.respondents, 10);
assert.equal(t.delayMin, 0);
assert.deepEqual(t.questions.map(q => q.id), ['q1', 'q2', 'q3', 'q4']);
assert.deepEqual(t.questions[0].options.map(o => o.id), ['o1', 'o2', 'o3']);
assert.equal(t.questions[0].options[1].redFlag, true);
assert.equal(t.questions[3].options.length, 0);
assert.throws(() => normalizeTemplate({ title: '', questions: Q }), /название/);
assert.throws(() => normalizeTemplate({ title: 'x', questions: [] }), /хотя бы один вопрос/);
assert.throws(() => normalizeTemplate({ title: 'x', questions: [Q[3]] }), /с кнопками/);
assert.throws(() => normalizeTemplate({ title: 'x', questions: [{ ...Q[0], options: [Q[0].options[0]] }] }), /минимум 2/);
// сохранённые id не переписываются (ответы ссылаются на них)
assert.deepEqual(normalizeTemplate({ title: 'x', questions: [{ ...Q[1], id: 'qq' }] }).questions[0].id, 'qq');
assert.equal(renderQuestion(Q[0].text, { meeting: '«Планёрка»', time: '10:00', organizer: 'Иванов' }), 'Была ли сегодня «Планёрка» в 10:00?');

// ── кнопки и время ──────────────────────────────────────────────────────────────────────────────────────────
assert.deepEqual(parsePollParams(pollParams(12, 2, 'o3')), { respondentId: 12, qIndex: 2, option: 'o3' });
assert.equal(parsePollParams('12:x:o3'), null);
assert.equal(parsePollParams('1;DROP'), null);
const msk = (s: string) => Date.parse(`${s}+03:00`);
assert.equal(isWorkTime(msk('2026-12-01T10:00:00')), true);  // вт
assert.equal(isWorkTime(msk('2026-12-01T19:00:00')), false); // после 19
assert.equal(isWorkTime(msk('2026-12-01T08:59:00')), false);
assert.equal(isWorkTime(msk('2026-12-05T12:00:00')), false); // сб
// планёрка 10:00 на 30 мин + задержка 15 → 10:45
assert.equal(pollDueAt(new Date(msk('2026-12-01T10:00:00')).toISOString(), 30, 15), msk('2026-12-01T10:45:00'));

console.log('assert-meeting-polls: OK');

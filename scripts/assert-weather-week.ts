// Недели погодного опроса «Аналитика» и выбор вопроса, на который пришёл ответ (инцидент 04.12, СПБ).
// Запуск: npm run test:weather-week
import assert from 'node:assert/strict';
import { mskDateOf, mondayOf, weekOfFridayAsk, weekOfMondayAsk, pickAnswerTarget, type PendingQuestion } from '../lib/weather/weekMath.ts';

const at = (iso: string) => new Date(iso); // ISO с явной зоной

// ── МСК vs UTC ──
assert.equal(mskDateOf(at('2026-12-06T21:30:00Z')), '2026-12-07', 'вс 21:30 UTC = пн 00:30 МСК');
assert.equal(mskDateOf(at('2026-12-04T20:59:00Z')), '2026-12-04', 'пт 23:59 МСК — ещё пятница');
assert.equal(mondayOf('2026-12-06'), '2026-11-30', 'воскресенье → понедельник той же недели');
assert.equal(mondayOf('2026-12-07'), '2026-12-07', 'понедельник → он же');
assert.equal(mondayOf('2027-01-03'), '2026-12-28', 'через Новый год');

// ── пятничный вопрос (Осипов, про текущую неделю) ──
assert.equal(weekOfFridayAsk(at('2026-12-04T16:00:00+03:00')), '2026-11-30', 'пт 16:00 МСК → неделя 30.11');
assert.equal(weekOfFridayAsk(at('2026-12-04T23:59:00+03:00')), '2026-11-30', 'пт поздний вечер МСК → неделя 30.11');

// ── понедельничный вопрос (про прошлую неделю) ──
assert.equal(weekOfMondayAsk(at('2026-12-07T09:00:00+03:00')), '2026-11-30', 'пн 09:00 МСК → прошлая неделя 30.11');
assert.equal(weekOfMondayAsk(at('2026-12-07T02:00:00+03:00')), '2026-11-30', 'пн 02:00 МСК (вс по UTC) → 30.11, не 23.11');
assert.equal(weekOfMondayAsk(at('2026-12-07T20:59:00+03:00')), '2026-11-30', 'пн 20:59 МСК → 30.11');

// ── на какой вопрос ответ ──
const q = (id: string, city: string, weekStart: string, askedIso: string): PendingQuestion =>
  ({ id, city, weekStart, askedAt: at(askedIso) });

// Инцидент: неделя 23.11 перезапрошена в пн 30.11 и осталась без ответа; в пт 04.12 спросили про 30.11.
const incident = [
  q('a', 'spb', '2026-11-23', '2026-11-30T09:01:00+03:00'),
  q('b', 'spb', '2026-11-30', '2026-12-04T16:00:00+03:00'),
];
assert.equal(pickAnswerTarget(incident)?.weekStart, '2026-11-30', 'ответ в пт вечером — в неделю пятничного вопроса');
assert.equal(pickAnswerTarget([...incident].reverse())?.weekStart, '2026-11-30', 'порядок строк из БД не важен');
// Ответ пришёл в субботу / в понедельник утром до нового вопроса — всё равно последний заданный.
assert.equal(pickAnswerTarget(incident)?.id, 'b', 'сб/пн-утро: последний вопрос — пятничный');

// Пн-перезапрос (про выходные) после пятничного — ответ к нему, неделя та же.
assert.equal(pickAnswerTarget([q('b', 'spb', '2026-11-30', '2026-12-07T09:00:00+03:00')])?.weekStart, '2026-11-30');

// Один человек — два города, вопросы ушли одним тиком: по очереди, раньшая неделя/город первыми.
const twoCities = [
  q('m', 'msk', '2026-11-30', '2026-12-07T09:00:05+03:00'),
  q('k', 'krd', '2026-11-30', '2026-12-07T09:00:01+03:00'),
  q('old', 'krd', '2026-11-23', '2026-11-30T09:00:00+03:00'), // старый неотвеченный — вытеснен
];
assert.equal(pickAnswerTarget(twoCities)?.id, 'k', 'тик: krd раньше msk');
assert.equal(pickAnswerTarget(twoCities.filter(x => x.id !== 'k'))?.id, 'm', 'второй ответ — msk, а не старый 23.11');

assert.equal(pickAnswerTarget([]), null, 'нет вопросов — ответ не наш');

console.log('assert-weather-week: ok');

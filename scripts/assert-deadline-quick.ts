// Быстрые кнопки срока (общий пикер БЧ/Задачника, 08.12): «Сегодня» — 17:50 и только при запасе ≥ 2 ч,
// «Завтра» и дальше — 17:50 (или выбранное время), выходные → понедельник. Всё по МСК.
// npm run test:tasker
import assert from 'node:assert/strict';
import { dayForTime, defaultDeadline, mskInputToIso, quickDeadline, relativeDeadline } from '../components/task-window/deadline';

// 2026-12-08 — вторник, 2026-12-11 — пятница. «Сейчас» задаём московским временем.
const at = (hmStr: string, ymd = '2026-12-08') => Date.parse(`${ymd}T${hmStr}:00+03:00`);

// 09:00 — «Сегодня» доступно, всё на 17:50
assert.equal(quickDeadline('today', at('09:00')), '2026-12-08T17:50');
assert.equal(quickDeadline('tomorrow', at('09:00')), '2026-12-09T17:50');
assert.equal(quickDeadline('plus3', at('09:00')), '2026-12-11T17:50');
assert.equal(quickDeadline('plus7', at('09:00')), '2026-12-15T17:50');
// 15:49 — до 17:50 2 ч 1 мин: ещё можно; ровно 15:50 — ровно 2 часа: можно
assert.equal(quickDeadline('today', at('15:49')), '2026-12-08T17:50');
assert.equal(quickDeadline('today', at('15:50')), '2026-12-08T17:50');
// 16:00 — меньше 2 часов: «Сегодня» неактивно, по умолчанию — завтра 17:50
assert.equal(quickDeadline('today', at('16:00')), null);
assert.equal(defaultDeadline(at('16:00')), '2026-12-09T17:50');
// 17:16 — тот самый случай владельца («34 минуты на ответ»): «Сегодня» нет, «Завтра» — 17:50, не 17:16
assert.equal(quickDeadline('today', at('17:16')), null);
assert.equal(quickDeadline('tomorrow', at('17:16')), '2026-12-09T17:50');
// 14:28 — переназначение: не «15:28», а сегодня 17:50
assert.equal(quickDeadline('today', at('14:28')), '2026-12-08T17:50');
// 23:30 — «Сегодня» нет, «Завтра» — следующий день 17:50 (не «через час» после полуночи)
assert.equal(quickDeadline('today', at('23:30')), null);
assert.equal(quickDeadline('tomorrow', at('23:30')), '2026-12-09T17:50');
assert.equal(defaultDeadline(at('23:30')), '2026-12-09T17:50');
// Выбранное время уважается: 12:00 в 09:00 — сегодня (3 ч запаса), в 10:30 — уже нет
assert.equal(quickDeadline('today', at('09:00'), '12:00'), '2026-12-08T12:00');
assert.equal(quickDeadline('today', at('10:30'), '12:00'), null);
assert.equal(quickDeadline('tomorrow', at('10:30'), '12:00'), '2026-12-09T12:00');

// Пятница: «Сегодня» как обычно, «Завтра» — понедельник, +3 дня (пн) — пн, +7 дней — следующая пятница
const fri = (h: string) => at(h, '2026-12-11');
assert.equal(quickDeadline('today', fri('10:00')), '2026-12-11T17:50');
assert.equal(quickDeadline('tomorrow', fri('10:00')), '2026-12-14T17:50');
assert.equal(quickDeadline('plus3', fri('10:00')), '2026-12-14T17:50');
assert.equal(quickDeadline('plus7', fri('10:00')), '2026-12-18T17:50');
assert.equal(defaultDeadline(fri('17:00')), '2026-12-14T17:50');
// Среда +3 дня = суббота → понедельник
assert.equal(quickDeadline('plus3', at('10:00', '2026-12-09')), '2026-12-14T17:50');

// Время без дня: сегодня, если запас ≥ 2 ч, иначе ближайший рабочий день
assert.equal(dayForTime('16:00', at('13:00')), '2026-12-08');
assert.equal(dayForTime('16:00', at('14:30')), '2026-12-09');
assert.equal(dayForTime('16:00', fri('15:00')), '2026-12-14');

// Защита от часового пояса браузера: строка поля — всегда МСК
assert.equal(mskInputToIso('2026-12-08T16:00'), '2026-12-08T13:00:00.000Z');
assert.equal(mskInputToIso(''), undefined);
// «сейчас» 23:30 МСК = 20:30 UTC того же дня; на UTC-браузере дата не должна съехать
assert.equal(quickDeadline('tomorrow', Date.parse('2026-12-08T20:30:00Z')), '2026-12-09T17:50');
// 01:00 МСК 09.12 = 22:00 UTC 08.12: «сегодня» по Москве уже 09.12
assert.equal(quickDeadline('today', Date.parse('2026-12-08T22:00:00Z')), '2026-12-09T17:50');

// Итог словами
assert.equal(relativeDeadline('2026-12-08T17:50', at('14:28')), 'сегодня, осталось 3 ч 22 мин');
assert.equal(relativeDeadline('2026-12-09T17:50', at('17:16')), 'завтра');
assert.equal(relativeDeadline('2026-12-14T17:50', fri('10:00')), 'через 3 дня');
assert.equal(relativeDeadline('2026-12-08T17:50', at('18:00')), 'уже прошло');

console.log('assert-deadline-quick: OK');

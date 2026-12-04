// Задачник: переносы срока (собрание 03.12 п.3) — рабочие дни и даты истории Битрикса.
// npm run test:tasker
import assert from 'node:assert/strict';
import { bxHistoryDate, workDaysBetween } from '../features/tasker/engine/deadlineMath';
import { TASKER_POSTPONE_PLATE_WORKDAYS } from '../features/tasker/types';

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

console.log('assert-tasker-control: OK');

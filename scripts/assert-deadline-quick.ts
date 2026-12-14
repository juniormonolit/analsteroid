// Быстрые кнопки срока (общий пикер БЧ/Задачника, 08.12): «Сегодня» — 17:50 и только при запасе ≥ 2 ч,
// «Завтра» и дальше — 17:50 (или выбранное время), выходные → понедельник. Всё по МСК.
// npm run test:tasker
import assert from 'node:assert/strict';
import { dayForTime, defaultDeadline, enoughLead, mskInputToIso, quickButtons, quickDeadline, relativeDeadline } from '../components/task-window/deadline';

// 2026-12-08 — вторник, 2026-12-11 — пятница. «Сейчас» задаём московским временем.
const at = (hmStr: string, ymd = '2026-12-08') => Date.parse(`${ymd}T${hmStr}:00+03:00`);

// 09:00 — «Сегодня» доступно, всё на 17:50
assert.equal(quickDeadline('today', at('09:00')), '2026-12-08T17:50');
assert.equal(quickDeadline('tomorrow', at('09:00')), '2026-12-09T17:50');
assert.equal(quickDeadline('plus3', at('09:00')), '2026-12-11T17:50');
assert.equal(quickDeadline('plus7', at('09:00')), '2026-12-15T17:50');
// С 14.12 «Сегодня» доступно ВСЕГДА (владелец: «Не могу ставить задачи день в день в БЧ после 16:00» →
// «Да пусть ставят на любое время. Хоть в прошлое»); запас < 2 ч — только предупреждение в пикере (enoughLead).
assert.equal(quickDeadline('today', at('15:49')), '2026-12-08T17:50');
assert.equal(quickDeadline('today', at('15:50')), '2026-12-08T17:50');
// 16:00 — «Сегодня» есть (тот самый случай жалобы 14.12), по умолчанию тоже сегодня 17:50, но с предупреждением
assert.equal(quickDeadline('today', at('16:00')), '2026-12-08T17:50');
assert.equal(defaultDeadline(at('16:00')), '2026-12-08T17:50');
assert.equal(enoughLead('2026-12-08T17:50', at('16:00')), false);
assert.equal(enoughLead('2026-12-08T17:50', at('15:50')), true);
// 17:16 — «Сегодня» 17:50 можно (34 минуты — предупреждение), «Завтра» — 17:50, не 17:16
assert.equal(quickDeadline('today', at('17:16')), '2026-12-08T17:50');
assert.equal(quickDeadline('tomorrow', at('17:16')), '2026-12-09T17:50');
// 14:28 — переназначение: не «15:28», а сегодня 17:50
assert.equal(quickDeadline('today', at('14:28')), '2026-12-08T17:50');
// 23:30 — «Сегодня» 17:50 уже прошло (можно — задача сразу просрочена); по умолчанию — «Завтра» 17:50
assert.equal(quickDeadline('today', at('23:30')), '2026-12-08T17:50');
assert.equal(quickDeadline('tomorrow', at('23:30')), '2026-12-09T17:50');
assert.equal(defaultDeadline(at('23:30')), '2026-12-09T17:50');
// Выбранное время уважается: 12:00 — сегодня в любое время суток
assert.equal(quickDeadline('today', at('09:00'), '12:00'), '2026-12-08T12:00');
assert.equal(quickDeadline('today', at('10:30'), '12:00'), '2026-12-08T12:00');
assert.equal(quickDeadline('tomorrow', at('10:30'), '12:00'), '2026-12-09T12:00');

// Пятница: «Сегодня» как обычно, «Завтра» — понедельник, +3 дня (пн) — пн, +7 дней — следующая пятница
const fri = (h: string) => at(h, '2026-12-11');
assert.equal(quickDeadline('today', fri('10:00')), '2026-12-11T17:50');
assert.equal(quickDeadline('tomorrow', fri('10:00')), '2026-12-14T17:50');
assert.equal(quickDeadline('plus3', fri('10:00')), '2026-12-14T17:50');
assert.equal(quickDeadline('plus7', fri('10:00')), '2026-12-18T17:50');
assert.equal(defaultDeadline(fri('17:00')), '2026-12-11T17:50'); // 17:50 ещё не наступило
assert.equal(defaultDeadline(fri('18:00')), '2026-12-14T17:50'); // наступило — следующий рабочий день
// Среда +3 дня = суббота → понедельник
assert.equal(quickDeadline('plus3', at('10:00', '2026-12-09')), '2026-12-14T17:50');

// Кнопки не врут и не дублируются (скриншот владельца 11.12: «Завтра · 14.12» и «+3 дня · 14.12» в пятницу).
const btn = (now: number, time?: string, taken?: string[]) => quickButtons(now, time, taken).map(b => `${b.label}${b.value ? ` ${b.value.slice(0, 10)}` : ''}`);
// Пятница: «Завтра» — это понедельник, так и подписано; «+3 дня» (тот же пн) не показывается
assert.deepEqual(btn(fri('10:00')), ['Сегодня 2026-12-11', 'Пн 2026-12-14', '+7 дней 2026-12-18']);
assert.match(quickButtons(fri('10:00')).find(b => b.key === 'tomorrow')!.hint!, /выпадает на субботу — срок переносится на понедельник/);
// Пятница вечером: «Сегодня» по-прежнему активно (14.12), остальное то же
assert.deepEqual(btn(fri('17:00')), ['Сегодня 2026-12-11', 'Пн 2026-12-14', '+7 дней 2026-12-18']);
// Вторник: всё календарное, подписи как были
assert.deepEqual(btn(at('09:00')), ['Сегодня 2026-12-08', 'Завтра 2026-12-09', '+3 дня 2026-12-11', '+7 дней 2026-12-15']);
// Среда: +3 дня = суббота → «Пн · 14.12», не «+3 дня»
assert.deepEqual(btn(at('10:00', '2026-12-09')), ['Сегодня 2026-12-09', 'Завтра 2026-12-10', 'Пн 2026-12-14', '+7 дней 2026-12-16']);
// Суббота: «Завтра» (вс) → «Пн · 14.12»; +7 дней (сб) → «Пн · 21.12»
assert.deepEqual(btn(at('10:00', '2026-12-12')), ['Сегодня 2026-12-12', 'Пн 2026-12-14', '+3 дня 2026-12-15', 'Пн 2026-12-21']);
// Своя кнопка канбана («До конца окна» на ту же дату) — быстрая с этой датой не дублируется
assert.deepEqual(btn(at('09:00'), undefined, ['2026-12-15']), ['Сегодня 2026-12-08', 'Завтра 2026-12-09', '+3 дня 2026-12-11']);
// Ни одной пары кнопок с одной датой — на любой день двух недель и любое время
for (let d = 0; d < 14; d++) for (const t of ['08:00', '16:30', '23:30']) {
  const days = quickButtons(at(t, '2026-12-07') + d * 86400_000).flatMap(b => (b.value ? [b.value.slice(0, 10)] : []));
  assert.equal(new Set(days).size, days.length, `дубль дат: ${days}`);
}

// Время без дня — всегда сегодня (14.12; раньше — завтра при запасе < 2 ч), даже прошедшее
assert.equal(dayForTime('16:00', at('13:00')), '2026-12-08');
assert.equal(dayForTime('16:00', at('14:30')), '2026-12-08');
assert.equal(dayForTime('16:00', fri('17:00')), '2026-12-11');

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

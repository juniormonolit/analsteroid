// «Выполнено за 7 / 30 / 90 дней» на доске Задачника (отзыв Попова 21.12): разбор ?done=, окно для закрытых,
// открытые остаются всегда; итог у сделки без закрытия — не «закрыта». npm run test:tasker (без БД).
import assert from 'node:assert/strict';
import { boardDoneWindowSql, inDoneWindow, parseDoneDays } from '../features/tasker/doneWindow';

// ?done=
assert.equal(parseDoneDays('7'), 7);
assert.equal(parseDoneDays('30'), 30);
assert.equal(parseDoneDays(' 90 '), 90);
assert.equal(parseDoneDays(''), undefined);
assert.equal(parseDoneDays(null), undefined);
assert.equal(parseDoneDays('365'), undefined, 'только разрешённые периоды');
assert.equal(parseDoneDays('7; drop'), undefined);

const now = Date.parse('2026-12-21T12:00:00Z');
const ago = (d: number) => new Date(now - d * 86_400_000).toISOString();
const base = { closedAt: null, verdict: null, kind: 'rop' as const, measuredAt: null };

// Открытая — всегда на доске.
assert.equal(inDoneWindow(base, 7, now), true);
// Задача РОПу, принятая 3 дня назад — видна за 7; 20 дней назад — только за 30 и 90.
assert.equal(inDoneWindow({ ...base, closedAt: ago(3) }, 7, now), true);
assert.equal(inDoneWindow({ ...base, closedAt: ago(20) }, 7, now), false);
assert.equal(inDoneWindow({ ...base, closedAt: ago(20) }, 30, now), true);
assert.equal(inDoneWindow({ ...base, closedAt: ago(80) }, 90, now), true);
// Практика с итогом без closed_at — по дате замера.
assert.equal(inDoneWindow({ ...base, kind: 'practice', verdict: 'achieved', measuredAt: ago(5) }, 7, now), true);
assert.equal(inDoneWindow({ ...base, kind: 'practice', verdict: 'achieved', measuredAt: ago(40) }, 30, now), false);
// Сделка: итог автопроверки к сроку без закрытия — задача ещё в работе, окно её не прячет.
assert.equal(inDoneWindow({ ...base, kind: 'deal', verdict: 'no_change', measuredAt: ago(50) }, 7, now), true);

// SQL: параметр — число дней, отсечки «Очистить» внутри нет.
const params: unknown[] = ['x'];
const sql = boardDoneWindowSql(30, params);
assert.deepEqual(params, ['x', 30]);
assert.match(sql, /make_interval\(days => \$2::int\)/);
assert.match(sql, /kind IS DISTINCT FROM 'deal'/);
assert.doesNotMatch(sql, /cleared/i);

console.log('assert-tasker-done-window: ok');

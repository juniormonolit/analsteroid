// Задачник: автопереоткрытие задач, закрытых в Битриксе без отчёта (11.12) — защита от петли и текст комментария.
// npm run test:tasker (моки, без БД и Битрикса)
import assert from 'node:assert/strict';
import { planReopen, reopenComment, REOPEN_MAX_PER_TASK, REOPEN_MIN_GAP_MS, type ReopenHistory } from '../features/tasker/engine/noReportReopenCore';

const now = Date.parse('2026-12-11T12:00:00+03:00');
const ago = (ms: number) => new Date(now - ms).toISOString();
const closed = '2026-12-10T15:00:00+03:00';

// Первое закрытие без отчёта — переоткрываем (1-й раз, не последний).
assert.deepEqual(planReopen([{ id: 7, closedAt: closed }], new Map(), now),
  [{ id: 7, action: 'reopen', attempt: 1, last: false }]);

// Закрыта до 01.12 — не трогаем.
assert.deepEqual(planReopen([{ id: 1, closedAt: '2026-11-30T23:59:00+03:00' }], new Map(), now),
  [{ id: 1, action: 'skip', reason: 'too_old' }]);
// Ровно с 00:00 МСК 01.12 — уже наша (задача 68 Новикова, 01.12).
assert.equal(planReopen([{ id: 68, closedAt: '2026-12-01T00:00:00+03:00' }], new Map(), now)[0].action, 'reopen');

// Закрыли снова через 10 минут после переоткрытия — ждём (не чаще раза в 30 мин).
const h = (count: number, lastAgoMs: number): Map<number, ReopenHistory> => new Map([[7, { count, lastAt: ago(lastAgoMs) }]]);
assert.deepEqual(planReopen([{ id: 7, closedAt: closed }], h(1, 10 * 60_000), now), [{ id: 7, action: 'skip', reason: 'too_soon' }]);
// Через 30 минут — второй раз.
assert.deepEqual(planReopen([{ id: 7, closedAt: closed }], h(1, REOPEN_MIN_GAP_MS), now), [{ id: 7, action: 'reopen', attempt: 2, last: false }]);
// Третий — последний (комментарий предупреждает).
assert.deepEqual(planReopen([{ id: 7, closedAt: closed }], h(2, 2 * 3600_000), now), [{ id: 7, action: 'reopen', attempt: 3, last: true }]);
// После трёх — больше не переоткрываем, сколько бы ни прошло.
assert.deepEqual(planReopen([{ id: 7, closedAt: closed }], h(REOPEN_MAX_PER_TASK, 30 * 86400_000), now), [{ id: 7, action: 'skip', reason: 'limit' }]);

// Петля на моке: менеджер закрывает задачу в Битриксе каждые 5 минут (тик), сутки подряд — не больше трёх переоткрытий.
{
  const hist = new Map<number, ReopenHistory>();
  let reopened = 0;
  for (let t = now; t < now + 86400_000; t += 5 * 60_000) {
    for (const d of planReopen([{ id: 5, closedAt: closed }], hist, t)) {
      if (d.action !== 'reopen') continue;
      reopened++;
      hist.set(5, { count: (hist.get(5)?.count ?? 0) + 1, lastAt: new Date(t).toISOString() });
    }
  }
  assert.equal(reopened, REOPEN_MAX_PER_TASK);
}

// Несколько задач — решения независимы (6 задач владельца из списка 11.12).
const six = [170, 7, 5, 171, 142, 68].map(id => ({ id, closedAt: closed }));
assert.equal(planReopen(six, new Map(), now).filter(d => d.action === 'reopen').length, 6);

// Комментарий: ссылка на задачу в Монолитике, про отчёт; на последнем — предупреждение.
const c1 = reopenComment('https://monolitika.mlt-it.ru/tasker?task=7', false);
assert.match(c1, /без отчёта/);
assert.match(c1, /\[url=https:\/\/monolitika\.mlt-it\.ru\/tasker\?task=7\]/);
assert.match(c1, /только через Монолитику/);
assert.doesNotMatch(c1, /останется закрытой/);
assert.match(reopenComment('u', true), /останется закрытой/);

console.log('assert-tasker-reopen: OK');

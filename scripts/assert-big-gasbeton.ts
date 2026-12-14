// «Большой чек по газобетону» (14.12): отбор, отсутствие дублей, срок, тексты — на моках, без БД и Битрикса.
// npm run test:big-gasbeton
import assert from 'node:assert/strict';
import {
  decideGasbeton, gasbetonBody, gasbetonBotMessage, gasbetonDeadline, gasbetonMarker, isWorkingYmd, parseGasbetonSettings, stripPhones,
  GASBETON_DEFAULTS, type GasbetonFacts,
} from '../features/big-deals-kanban/gasbeton/rules';
import { runGasbeton, type GasbetonDeps, type GasbetonMark, type GasbetonPrepared } from '../features/big-deals-kanban/gasbeton/run';

const msk = (s: string) => new Date(`${s}+03:00`);

// ── настройки ──
const s0 = parseGasbetonSettings(undefined);
assert.equal(s0.minAmount, 250_000);
assert.equal(s0.productGroup, 'Газобетон');
assert.equal(s0.creatorId, '1860');
assert.deepEqual(s0.auditorIds, ['1923']);
assert.equal(s0.since, null);
const s1 = parseGasbetonSettings({ min_amount: 300000, executor_id: 4321, product_group: ' Газобетон ', deadline_time: '25:99', since: '2026-12-14T10:00:00Z', auditor_ids: ['1923', 'x'] });
assert.equal(s1.minAmount, 300_000);
assert.equal(s1.executorId, '4321');
assert.equal(s1.deadlineTime, '17:50'); // мусор → умолчание
assert.deepEqual(s1.auditorIds, ['1923']);
assert.equal(parseGasbetonSettings({ enabled: false }).enabled, false);

// ── отбор ──
const S = { ...GASBETON_DEFAULTS, since: '2026-12-14T09:00:00.000Z' };
const cand = (o: Partial<GasbetonPrepared> = {}): GasbetonPrepared => ({
  bigTaskId: 501, dealId: 9001, createdAt: '2026-12-14T10:00:00.000Z', amount: 260_000, headGroup: 'Газобетон', facts: null, ...o,
});
assert.equal(decideGasbeton(cand(), S), 'match');
assert.equal(decideGasbeton(cand({ amount: 250_000 }), S), 'match', 'ровно порог — подходит (≥)');
assert.equal(decideGasbeton(cand({ amount: 249_999 }), S), 'skip');
assert.equal(decideGasbeton(cand({ amount: null }), S), 'skip');
assert.equal(decideGasbeton(cand({ headGroup: 'газобетон' }), S), 'match', 'регистр не важен');
assert.equal(decideGasbeton(cand({ headGroup: 'Кирпич' }), S), 'skip');
assert.equal(decideGasbeton(cand({ headGroup: null }), S), 'skip');
assert.equal(decideGasbeton(cand({ headGroup: undefined }), S), 'wait', 'сделки ещё нет в sa.deals — ждём');
assert.equal(decideGasbeton(cand({ dealId: null }), S), 'skip');
assert.equal(decideGasbeton(cand({ createdAt: '2026-12-14T08:59:59.000Z' }), S), 'skip', 'до отсечки — задним числом не создаём');
assert.equal(decideGasbeton(cand(), { ...S, since: null }), 'skip', 'нет отсечки — ничего');

// ── срок: сегодня 17:50, после 17:50 — следующий рабочий день 17:50 ──
const iso = (s: string) => msk(s).toISOString();
assert.equal(gasbetonDeadline(msk('2026-12-14T10:00:00')), iso('2026-12-14T17:50:00'), 'пн утром — сегодня');
assert.equal(gasbetonDeadline(msk('2026-12-14T17:49:59')), iso('2026-12-14T17:50:00'));
assert.equal(gasbetonDeadline(msk('2026-12-14T17:50:00')), iso('2026-12-15T17:50:00'), 'ровно 17:50 — уже следующий день');
assert.equal(gasbetonDeadline(msk('2026-12-14T21:00:00')), iso('2026-12-15T17:50:00'), 'пн вечером — вт');
assert.equal(gasbetonDeadline(msk('2026-12-18T18:30:00')), iso('2026-12-21T17:50:00'), 'пт вечером — пн');
assert.equal(gasbetonDeadline(msk('2026-12-19T11:00:00')), iso('2026-12-21T17:50:00'), 'сб — ближайший рабочий пн');
assert.equal(gasbetonDeadline(msk('2026-12-14T23:30:00')), iso('2026-12-15T17:50:00'), 'поздний вечер (по UTC ещё тот же день)');
assert.equal(gasbetonDeadline(msk('2026-12-14T00:10:00')), iso('2026-12-14T17:50:00'), 'после полуночи МСК (по UTC — вчера)');
assert.equal(gasbetonDeadline(msk('2026-12-30T19:00:00'), '17:50', ymd => !['2026-12-31', '2027-01-01'].includes(ymd) && isWorkingYmd(ymd)),
  iso('2027-01-04T17:50:00'), 'праздники пропускаются');
assert.equal(gasbetonDeadline(msk('2026-12-14T10:00:00'), '12:30'), iso('2026-12-14T12:30:00'), 'время — из настроек');
assert.ok(isWorkingYmd('2026-12-14') && !isWorkingYmd('2026-12-19'));

// ── тексты: без телефонов, BB только B/URL в сообщении ──
assert.equal(stripPhones('ООО Ромашка +7 (916) 123-45-67'), 'ООО Ромашка');
assert.equal(stripPhones('Иван Петров, 89161234567'), 'Иван Петров');
const facts: GasbetonFacts = {
  client: 'Иван Петров +7 916 123 45 67', amount: 312_500, manager: 'Сидоров Пётр',
  products: [{ name: 'Газобетон D500 Bonolit', quantity: '24' }, { name: 'Клей для газобетона', quantity: null }],
  dealId: 9001, dealTitle: 'Сделка Петрова', dealUrl: 'https://td.monolit-crm.ru/crm/deal/details/9001/', bigTaskId: 501,
  bigTaskUrl: 'https://td.monolit-crm.ru/company/personal/user/0/tasks/task/view/501/',
};
const msg = gasbetonBotMessage(facts, 'https://monolitika.mlt-it.ru/tasker?task=77');
assert.ok(msg.startsWith('[B]Новый большой чек по газобетону[/B]'), msg);
assert.ok(msg.includes('Иван Петров') && !/916|123/.test(msg), msg);
assert.ok(msg.includes('312 500 ₽') && msg.includes('Сидоров Пётр') && msg.includes('[URL=https://monolitika.mlt-it.ru/tasker?task=77]'), msg);
assert.deepEqual([...msg.matchAll(/\[\/?([A-Z]+)/g)].map(m => m[1]).filter((v, i, a) => a.indexOf(v) === i).sort(), ['B', 'URL']);
const body = gasbetonBody(facts);
assert.ok(body.includes('Газобетон D500 Bonolit × 24') && body.includes(facts.dealUrl) && body.includes(facts.bigTaskUrl) && !/916/.test(body), body);

// ── проход: ровно одна задача на задачу БЧ, повторный тик не плодит дубли, сбой досоздаётся ──
function harness(list: GasbetonPrepared[], opts: { failCreateOnce?: boolean; notify?: 'sent' | 'disabled' | 'failed' } = {}) {
  const marks = new Map<number, GasbetonMark>();
  const tasks = new Map<string, { id: number; deadline: string; executor: string; bigTaskId: number }>(); // по маркеру (UNIQUE)
  const sent: string[] = [];
  let failNext = !!opts.failCreateOnce;
  let now = msk('2026-12-14T15:00:00');
  const deps: GasbetonDeps = {
    now: () => now,
    candidates: async since => list.filter(c => c.createdAt >= since),
    marks: async ids => new Map(ids.filter(id => marks.has(id)).map(id => [id, { ...marks.get(id)! }])),
    claim: async c => { if (!marks.has(c.bigTaskId)) marks.set(c.bigTaskId, { bigTaskId: c.bigTaskId, taskerTaskId: null, notify: null }); },
    createTask: async ({ candidate, executor, deadlineIso, marker }) => {
      if (failNext) { failNext = false; throw new Error('БД моргнула'); }
      const t = tasks.get(marker) ?? { id: 100 + tasks.size, deadline: deadlineIso, executor: executor.id, bigTaskId: candidate.bigTaskId };
      tasks.set(marker, t);
      marks.get(candidate.bigTaskId)!.taskerTaskId = t.id;
      return t.id;
    },
    executor: async () => ({ id: '7777', name: 'Лемантович Анастасия' }),
    notify: async (to, f, id) => { sent.push(`${to}:${f.bigTaskId}:${id}`); return opts.notify ?? 'sent'; },
    setNotify: async (id, st) => { marks.get(id)!.notify = st; },
  };
  return { deps, marks, tasks, sent, setNow: (d: Date) => { now = d; } };
}

const withFacts = (o: Partial<GasbetonPrepared>) => cand({ facts: { ...facts, bigTaskId: o.bigTaskId ?? 501 }, ...o });
const list = [
  withFacts({ bigTaskId: 501 }),                                 // подходит
  withFacts({ bigTaskId: 502, amount: 180_000 }),                // в БЧ, но меньше 250 тыс.
  withFacts({ bigTaskId: 503, headGroup: 'Кирпич' }),            // не газобетон
  withFacts({ bigTaskId: 504, headGroup: undefined, facts: null }), // сделка не доехала — ждём
  withFacts({ bigTaskId: 505, createdAt: '2026-12-13T10:00:00.000Z' }), // до отсечки
  withFacts({ bigTaskId: 506, amount: 1_200_000 }),              // подходит
];

const main = async () => {
  {
    const h = harness(list);
    const r1 = await runGasbeton(S, h.deps);
    assert.equal(r1.created, 2, JSON.stringify(r1));
    assert.equal(r1.notified, 2);
    assert.equal(r1.waiting, 1);
    assert.deepEqual([...h.tasks.values()].map(t => t.bigTaskId).sort(), [501, 506]);
    assert.ok([...h.tasks.keys()].every(k => /^TSK-bg50[16]$/.test(k)));
    assert.equal([...h.tasks.values()][0].deadline, iso('2026-12-14T17:50:00'));
    assert.equal([...h.tasks.values()][0].executor, '7777');
    // второй и третий тик — ни новых задач, ни повторных сообщений
    const r2 = await runGasbeton(S, h.deps);
    const r3 = await runGasbeton(S, h.deps);
    assert.equal(r2.created + r3.created, 0);
    assert.equal(r2.notified + r3.notified, 0);
    assert.equal(h.tasks.size, 2);
    assert.equal(h.sent.length, 2);
    // сделка 504 доехала до sa.deals и оказалась газобетоном — ставится одна задача
    list[3] = withFacts({ bigTaskId: 504 });
    const r4 = await runGasbeton(S, h.deps);
    assert.equal(r4.created, 1);
    assert.equal(h.tasks.size, 3);
    list[3] = withFacts({ bigTaskId: 504, headGroup: undefined, facts: null });
  }
  {
    // сбой создания: отметка есть, задачи нет → следующий тик досоздаёт ровно одну
    const h = harness([withFacts({ bigTaskId: 601 })], { failCreateOnce: true });
    const r1 = await runGasbeton(S, h.deps);
    assert.equal(r1.created, 0);
    assert.equal(r1.errors.length, 1);
    assert.equal(h.marks.get(601)?.taskerTaskId, null);
    const r2 = await runGasbeton(S, h.deps);
    assert.equal(r2.created, 1);
    assert.equal(h.tasks.size, 1);
    assert.equal(h.sent.length, 1);
  }
  {
    // функция бота выключена — задача создаётся, сообщение не повторяем; сбой отправки — повторяем
    const h = harness([withFacts({ bigTaskId: 701 })], { notify: 'disabled' });
    await runGasbeton(S, h.deps);
    await runGasbeton(S, h.deps);
    assert.equal(h.sent.length, 1);
    const f = harness([withFacts({ bigTaskId: 702 })], { notify: 'failed' });
    await runGasbeton(S, f.deps);
    await runGasbeton(S, f.deps);
    assert.equal(f.tasks.size, 1, 'повтор сообщения не создаёт вторую задачу');
    assert.equal(f.sent.length, 2);
  }
  {
    // выключено / нет отсечки — ничего
    const h = harness(list);
    assert.equal((await runGasbeton({ ...S, enabled: false }, h.deps)).created, 0);
    assert.equal((await runGasbeton({ ...S, since: null }, h.deps)).created, 0);
    assert.equal(h.tasks.size, 0);
  }
  {
    // окно 48 ч: задача БЧ старше двух суток не подхватывается, даже если после отсечки
    const h = harness([withFacts({ bigTaskId: 801, createdAt: '2026-12-10T10:00:00.000Z' })]);
    assert.equal((await runGasbeton({ ...S, since: '2026-12-01T00:00:00.000Z' }, h.deps)).created, 0);
  }
  assert.equal(gasbetonMarker(501), 'TSK-bg501');
  console.log('big-gasbeton OK');
};
main().catch(e => { console.error(e); process.exit(1); });

// «Большой чек по газобетону», схема v2 (15.12): отбор, задача менеджеру, адрес (пустой / «Париж» — отказ), задача отделу
// после адреса, отсутствие дублей на обоих шагах, сроки, переход со схемы v1 — на моках, без БД и Битрикса.
// npm run test:big-gasbeton
import assert from 'node:assert/strict';
import {
  addWorkHours, addressBotMessage, addressMarker, bigTaskIdOfAddressMarker, decideGasbeton, gasbetonBody, gasbetonBotMessage,
  gasbetonDeadline, gasbetonMarker, isAddressTaskMarker, isWorkingYmd, parseGasbetonSettings, prefillAddress, stripPhones,
  validateObjectAddress, GASBETON_DEFAULTS, PICKUP_ADDRESS_ERROR, type GasbetonFacts,
} from '../features/big-deals-kanban/gasbeton/rules';
import { runGasbeton, type GasbetonAddressed, type GasbetonDeps, type GasbetonMark, type GasbetonPrepared } from '../features/big-deals-kanban/gasbeton/run';
import { isControlled, submitsForReview } from '../features/tasker/engine/control';
import { reopenComment } from '../features/tasker/engine/noReportReopenCore';

const msk = (s: string) => new Date(`${s}+03:00`);
const iso = (s: string) => msk(s).toISOString();

// ── настройки ──
const s0 = parseGasbetonSettings(undefined);
assert.equal(s0.minAmount, 250_000);
assert.equal(s0.creatorId, '1860');
assert.deepEqual(s0.auditorIds, ['1923']);
assert.equal(s0.managerHours, 2);
assert.equal(s0.v2Since, null);
const s1 = parseGasbetonSettings({ min_amount: 300000, executor_id: 4321, manager_hours: 3, work_from: '10:00', work_to: '09:00', v2_since: '2026-12-15T10:00:00Z', deadline_time: '25:99' });
assert.equal(s1.minAmount, 300_000);
assert.equal(s1.executorId, '4321');
assert.equal(s1.managerHours, 3);
assert.deepEqual([s1.workFrom, s1.workTo], ['09:00', '18:00'], 'окно наоборот — умолчание');
assert.equal(s1.deadlineTime, '17:50');
assert.equal(s1.v2Since, '2026-12-15T10:00:00.000Z');

// ── отбор (отсечка — v2Since) ──
const S = { ...GASBETON_DEFAULTS, since: '2026-12-14T06:00:00.000Z', v2Since: '2026-12-15T09:00:00.000Z' };
const base = (o: Partial<GasbetonPrepared> = {}): GasbetonPrepared => ({
  bigTaskId: 501, dealId: 9001, createdAt: '2026-12-15T10:00:00.000Z', amount: 260_000, headGroup: 'Газобетон', facts: null,
  manager: { id: '3001', name: 'Сидоров Пётр' }, ...o,
});
assert.equal(decideGasbeton(base(), S), 'match');
assert.equal(decideGasbeton(base({ amount: 250_000 }), S), 'match', 'ровно порог (≥)');
assert.equal(decideGasbeton(base({ amount: 249_999 }), S), 'skip');
assert.equal(decideGasbeton(base({ amount: null }), S), 'skip');
assert.equal(decideGasbeton(base({ headGroup: 'газобетон' }), S), 'match', 'регистр не важен');
assert.equal(decideGasbeton(base({ headGroup: 'Кирпич' }), S), 'skip');
assert.equal(decideGasbeton(base({ headGroup: undefined }), S), 'wait', 'сделки ещё нет в sa.deals');
assert.equal(decideGasbeton(base({ dealId: null }), S), 'skip');
assert.equal(decideGasbeton(base({ createdAt: '2026-12-15T08:59:59.000Z' }), S), 'skip', 'до выкатки v2 — не по новой схеме');
assert.equal(decideGasbeton(base(), { ...S, v2Since: null }), 'skip');

// ── срок менеджеру: 2 рабочих часа (будни 09–18 МСК, праздники) ──
assert.equal(addWorkHours(msk('2026-12-15T10:00:00'), 2), iso('2026-12-15T12:00:00'));
assert.equal(addWorkHours(msk('2026-12-15T17:00:00'), 2), iso('2026-12-16T10:00:00'), 'час сегодня + час завтра');
assert.equal(addWorkHours(msk('2026-12-15T07:30:00'), 2), iso('2026-12-15T11:00:00'), 'до начала дня — от 09:00');
assert.equal(addWorkHours(msk('2026-12-15T19:00:00'), 2), iso('2026-12-16T11:00:00'), 'вечером — от 09:00 завтра');
assert.equal(addWorkHours(msk('2026-12-18T17:30:00'), 2), iso('2026-12-21T10:30:00'), 'пятница → понедельник');
assert.equal(addWorkHours(msk('2026-12-19T12:00:00'), 2), iso('2026-12-21T11:00:00'), 'суббота → понедельник');
assert.equal(addWorkHours(msk('2026-04-30T17:00:00'), 2), iso('2026-05-04T10:00:00'), '1 мая (пт) — праздник, дальше выходные');
assert.equal(addWorkHours(msk('2026-12-30T17:30:00'), 1), iso('2027-01-01T09:30:00'), '31.12.2026 выходной (2027 в календаре ещё нет — наивные будни)');
assert.ok(!isWorkingYmd('2026-12-31'), 'производственный календарь 2026: 31.12 выходной');
assert.equal(addWorkHours(msk('2026-12-15T10:00:00'), 3, '10:00', '19:00'), iso('2026-12-15T13:00:00'), 'окно и часы — из настроек');
// ── срок отделу: сегодня 17:50, позже — следующий рабочий день ──
assert.equal(gasbetonDeadline(msk('2026-12-15T10:00:00')), iso('2026-12-15T17:50:00'));
assert.equal(gasbetonDeadline(msk('2026-12-15T17:50:00')), iso('2026-12-16T17:50:00'), 'ровно 17:50 — уже завтра');
assert.equal(gasbetonDeadline(msk('2026-12-18T18:30:00')), iso('2026-12-21T17:50:00'), 'пт вечером — пн');
assert.equal(gasbetonDeadline(msk('2026-12-19T11:00:00')), iso('2026-12-21T17:50:00'), 'сб — пн');

// ── адрес объекта ──
assert.deepEqual(validateObjectAddress(''), { ok: false, error: 'Укажите адрес объекта — без него задачу не закрыть' });
assert.equal(validateObjectAddress('   ').ok, false);
assert.deepEqual(validateObjectAddress('Париж'), { ok: false, error: PICKUP_ADDRESS_ERROR });
assert.deepEqual(validateObjectAddress('самовывоз Париж, склад'), { ok: false, error: PICKUP_ADDRESS_ERROR });
assert.equal(validateObjectAddress('123').ok, false, 'не адрес');
assert.deepEqual(validateObjectAddress('  Химки,  ул. Заводская, 5 '), { ok: true, address: 'Химки, ул. Заводская, 5' });
assert.equal(validateObjectAddress('Краснодар, 1-й Парижский проезд, 3').ok, true, '«Парижский» — настоящий адрес');
assert.equal(prefillAddress('Париж'), null, 'самовывоз не подставляем');
assert.equal(prefillAddress(' Москва, Ленинский пр., 10 '), 'Москва, Ленинский пр., 10');
assert.equal(prefillAddress(null), null);

// ── маркеры и контроль: задачу «адрес» менеджер закрывает сам, без приёмки ──
assert.equal(addressMarker(501), 'TSK-bga501');
assert.equal(gasbetonMarker(501), 'TSK-bg501');
assert.ok(isAddressTaskMarker('TSK-bga501') && !isAddressTaskMarker('TSK-bg501') && !isAddressTaskMarker('TSK-1a2b3c4d'));
assert.equal(bigTaskIdOfAddressMarker('TSK-bga501'), 501);
const row = { kind: 'deal' as const, task_control: false, executor_bitrix_id: '3001', creator_bitrix_id: '1860', manager_bitrix_id: '3001' };
assert.equal(isControlled({ ...row, marker: 'TSK-bga501' }), false);
assert.equal(submitsForReview({ ...row, marker: 'TSK-bga501' }, '3001'), false);
assert.equal(isControlled({ ...row, marker: 'TSK-bg501' }), true, 'задача отделу и прочие по сделке — с контролем');
assert.equal(submitsForReview({ ...row, marker: 'TSK-1a2b3c4d' }, '3001'), true);
assert.ok(reopenComment('https://x/tasker?task=1', false, 'address').includes('без адреса объекта'));

// ── тексты: без телефонов, BB только B/URL ──
assert.equal(stripPhones('ООО Ромашка +7 (916) 123-45-67'), 'ООО Ромашка');
const facts: GasbetonFacts = {
  client: 'Иван Петров +7 916 123 45 67', amount: 312_500, manager: 'Сидоров Пётр',
  products: [{ name: 'Газобетон D500 Bonolit', quantity: '24' }],
  dealId: 9001, dealTitle: 'Сделка Петрова', dealUrl: 'https://td.monolit-crm.ru/crm/deal/details/9001/', bigTaskId: 501,
  bigTaskUrl: 'https://td.monolit-crm.ru/company/personal/user/0/tasks/task/view/501/',
};
const bbTags = (m: string) => [...m.matchAll(/\[\/?([A-Z]+)/g)].map(x => x[1]).filter((v, i, a) => a.indexOf(v) === i).sort();
const mm = addressBotMessage(facts, 'https://monolitika.mlt-it.ru/tasker?task=70', iso('2026-12-15T12:00:00'));
assert.ok(mm.includes('укажите адрес объекта') && mm.includes('312 500 ₽') && mm.includes('15.12') && !/916/.test(mm), mm);
assert.deepEqual(bbTags(mm), ['B', 'URL']);
const em = gasbetonBotMessage({ ...facts, address: 'Химки, ул. Заводская, 5' }, 'https://monolitika.mlt-it.ru/tasker?task=77');
assert.ok(em.startsWith('[B]Новый большой чек по газобетону[/B]') && em.includes('Адрес объекта: Химки, ул. Заводская, 5') && !/916/.test(em), em);
assert.deepEqual(bbTags(em), ['B', 'URL']);
assert.ok(gasbetonBody({ ...facts, address: 'Химки, ул. Заводская, 5' }).includes('Адрес объекта (от менеджера): Химки'));

// ── проход на моках ──
function harness(list: GasbetonPrepared[], opts: { failManagerOnce?: boolean; notify?: 'sent' | 'disabled' | 'failed'; v1?: number[] } = {}) {
  const marks = new Map<number, GasbetonMark & { dealId: number; amount: number | null }>();
  for (const id of opts.v1 ?? []) marks.set(id, { bigTaskId: id, scheme: 'v1', managerTaskId: null, managerNotify: null, address: null, taskerTaskId: 900 + id, notify: 'sent', dealId: 9001, amount: 1 });
  const tasks = new Map<string, { id: number; to: string; deadline: string; bigTaskId: number; address?: string | null }>(); // по маркеру (UNIQUE)
  const sent: string[] = [];
  let failNext = !!opts.failManagerOnce;
  let now = msk('2026-12-15T15:00:00');
  const upsertTask = (marker: string, to: string, deadline: string, bigTaskId: number, address?: string | null) => {
    const t = tasks.get(marker) ?? { id: 100 + tasks.size, to, deadline, bigTaskId, address };
    tasks.set(marker, t);
    return t.id;
  };
  const deps: GasbetonDeps = {
    now: () => now,
    candidates: async since => list.filter(c => c.createdAt >= since),
    marks: async ids => new Map(ids.filter(id => marks.has(id)).map(id => [id, { ...marks.get(id)! }])),
    claim: async c => { if (!marks.has(c.bigTaskId)) marks.set(c.bigTaskId, { bigTaskId: c.bigTaskId, scheme: 'v2', managerTaskId: null, managerNotify: null, address: null, taskerTaskId: null, notify: null, dealId: c.dealId!, amount: c.amount }); },
    createManagerTask: async ({ candidate, manager, deadlineIso, marker }) => {
      if (failNext) { failNext = false; throw new Error('БД моргнула'); }
      const id = upsertTask(marker, manager.id, deadlineIso, candidate.bigTaskId);
      marks.get(candidate.bigTaskId)!.managerTaskId = id;
      return id;
    },
    notifyManager: async (to, f, id) => { sent.push(`m:${to}:${f.bigTaskId}:${id}`); return opts.notify ?? 'sent'; },
    setManagerNotify: async (id, st) => { marks.get(id)!.managerNotify = st; },
    addressed: async () => [...marks.values()]
      .filter(m => m.scheme === 'v2' && m.address && (!m.taskerTaskId || !m.notify || m.notify === 'failed'))
      .map((m): GasbetonAddressed => ({ bigTaskId: m.bigTaskId, dealId: m.dealId, amount: m.amount, address: m.address!, taskerTaskId: m.taskerTaskId, notify: m.notify })),
    factsFor: async a => ({ facts: { ...facts, bigTaskId: a.bigTaskId } }),
    createTask: async ({ bigTaskId, facts: f, executor, deadlineIso, marker }) => {
      const id = upsertTask(marker, executor.id, deadlineIso, bigTaskId, f.address);
      marks.get(bigTaskId)!.taskerTaskId = id;
      return id;
    },
    executor: async () => ({ id: '7777', name: 'Лемантович Анастасия' }),
    notify: async (to, f, id) => { sent.push(`e:${to}:${f.bigTaskId}:${id}:${f.address}`); return opts.notify ?? 'sent'; },
    setNotify: async (id, st) => { marks.get(id)!.notify = st; },
  };
  /** Менеджер закрыл задачу с адресом (patch.ts → recordObjectAddress: только v2 и только если адреса ещё нет). */
  const giveAddress = (bigTaskId: number, raw: string) => {
    const v = validateObjectAddress(raw);
    if (!v.ok) return v.error;
    const m = marks.get(bigTaskId);
    if (m && m.scheme === 'v2' && !m.address) m.address = v.address;
    return null;
  };
  return { deps, marks, tasks, sent, giveAddress, setNow: (d: Date) => { now = d; } };
}

const withFacts = (o: Partial<GasbetonPrepared>) => base({ facts: { ...facts, bigTaskId: o.bigTaskId ?? 501 }, ...o });
const byMarker = (h: ReturnType<typeof harness>, m: string) => h.tasks.get(m);

const main = async () => {
  {
    const list = [
      withFacts({ bigTaskId: 501 }),                                    // подходит
      withFacts({ bigTaskId: 502, amount: 180_000 }),                   // меньше порога
      withFacts({ bigTaskId: 503, headGroup: 'Кирпич' }),               // не газобетон
      withFacts({ bigTaskId: 504, headGroup: undefined, facts: null }), // сделка не доехала — ждём
      withFacts({ bigTaskId: 505, createdAt: '2026-12-15T08:00:00.000Z' }), // до выкатки v2
      withFacts({ bigTaskId: 506, amount: 1_200_000, manager: { id: '3002', name: 'Козлова Анна' } }),
    ];
    const h = harness(list);
    // шаг 1: задачи менеджерам, отделу — ничего
    const r1 = await runGasbeton(S, h.deps);
    assert.equal(r1.managerTasks, 2, JSON.stringify(r1));
    assert.equal(r1.managerNotified, 2);
    assert.equal(r1.created, 0, 'отделу — только после адреса');
    assert.equal(r1.waiting, 1);
    assert.equal(byMarker(h, 'TSK-bga501')?.to, '3001');
    assert.equal(byMarker(h, 'TSK-bga506')?.to, '3002');
    assert.equal(byMarker(h, 'TSK-bga501')?.deadline, iso('2026-12-15T17:00:00'), '15:00 + 2 рабочих часа');
    assert.deepEqual(h.sent.sort(), ['m:3001:501:100', 'm:3002:506:101']);
    // повторные тики — без дублей
    await runGasbeton(S, h.deps); await runGasbeton(S, h.deps);
    assert.equal(h.tasks.size, 2);
    assert.equal(h.sent.length, 2);
    // отказ без адреса и с «Париж» — задачи отделу нет
    assert.ok(h.giveAddress(501, ''));
    assert.equal(h.giveAddress(501, 'Париж'), PICKUP_ADDRESS_ERROR);
    assert.equal((await runGasbeton(S, h.deps)).created, 0);
    // просрочил (время идёт, адреса нет) — отделу ничего
    h.setNow(msk('2026-12-16T12:00:00'));
    assert.equal((await runGasbeton(S, h.deps)).created, 0);
    assert.equal(h.tasks.size, 2);
    // адрес дали → задача отделу, срок 17:50, адрес в задаче и сообщении
    assert.equal(h.giveAddress(501, 'Химки, ул. Заводская, 5'), null);
    const r2 = await runGasbeton(S, h.deps);
    assert.equal(r2.created, 1);
    assert.equal(r2.notified, 1);
    const ex = byMarker(h, 'TSK-bg501')!;
    assert.equal(ex.to, '7777');
    assert.equal(ex.deadline, iso('2026-12-16T17:50:00'));
    assert.equal(ex.address, 'Химки, ул. Заводская, 5');
    assert.ok(h.sent.includes('e:7777:501:102:Химки, ул. Заводская, 5'));
    // повторный адрес не перетирает первый, повторные тики — без второй задачи и второго сообщения
    h.giveAddress(501, 'Москва, другой адрес, 1');
    await runGasbeton(S, h.deps); await runGasbeton(S, h.deps);
    assert.equal([...h.tasks.keys()].filter(k => k === 'TSK-bg501').length, 1);
    assert.equal(h.tasks.size, 3);
    assert.equal(h.sent.filter(x => x.startsWith('e:')).length, 1);
    assert.equal(h.marks.get(501)?.address, 'Химки, ул. Заводская, 5');
    // сделка 504 доехала — одна задача менеджеру
    list[3] = withFacts({ bigTaskId: 504 });
    assert.equal((await runGasbeton(S, h.deps)).managerTasks, 1);
    assert.equal((await runGasbeton(S, h.deps)).managerTasks, 0);
  }
  {
    // переход: задачи БЧ, отмеченные схемой v1, не трогаем (ни задачи менеджеру, ни задачи отделу)
    const h = harness([withFacts({ bigTaskId: 601 })], { v1: [601] });
    const r = await runGasbeton(S, h.deps);
    assert.equal(r.managerTasks + r.created, 0);
    assert.equal(h.giveAddress(601, 'Химки, ул. Заводская, 5'), null);
    assert.equal((await runGasbeton(S, h.deps)).created, 0, 'адрес к v1-отметке не пишется');
    assert.equal(h.tasks.size, 0);
  }
  {
    // сбой создания задачи менеджеру: отметка есть, задачи нет → следующий тик досоздаёт ровно одну
    const h = harness([withFacts({ bigTaskId: 701 })], { failManagerOnce: true });
    const r1 = await runGasbeton(S, h.deps);
    assert.equal(r1.managerTasks, 0);
    assert.equal(r1.errors.length, 1);
    assert.equal((await runGasbeton(S, h.deps)).managerTasks, 1);
    await runGasbeton(S, h.deps);
    assert.equal(h.tasks.size, 1);
    assert.equal(h.sent.length, 1);
  }
  {
    // функция бота выключена — задача ставится, сообщение не повторяем; сбой отправки — повторяем без второй задачи
    const off = harness([withFacts({ bigTaskId: 801 })], { notify: 'disabled' });
    await runGasbeton(S, off.deps); await runGasbeton(S, off.deps);
    assert.equal(off.sent.length, 1);
    const bad = harness([withFacts({ bigTaskId: 802 })], { notify: 'failed' });
    await runGasbeton(S, bad.deps); await runGasbeton(S, bad.deps);
    assert.equal(bad.tasks.size, 1);
    assert.equal(bad.sent.length, 2);
  }
  {
    // выключено / нет отсечки v2 / старше 48 ч — ничего
    const h = harness([withFacts({ bigTaskId: 901 })]);
    assert.equal((await runGasbeton({ ...S, enabled: false }, h.deps)).managerTasks, 0);
    assert.equal((await runGasbeton({ ...S, v2Since: null }, h.deps)).managerTasks, 0);
    const old = harness([withFacts({ bigTaskId: 902, createdAt: '2026-12-10T10:00:00.000Z' })]);
    assert.equal((await runGasbeton({ ...S, v2Since: '2026-12-01T00:00:00.000Z' }, old.deps)).managerTasks, 0);
    assert.equal(h.tasks.size + old.tasks.size, 0);
  }
  console.log('big-gasbeton OK');
};
main().catch(e => { console.error(e); process.exit(1); });

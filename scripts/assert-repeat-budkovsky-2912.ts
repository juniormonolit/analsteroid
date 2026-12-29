// Правки по отзывам Будковского 29.12: «НЕ ТРОГАТЬ» не меняет стадию, срок сданной задачи переносится, файл чата открывается
// через автора. Мок Битрикса — подмена fetch и токенов; в боевой Битрикс ничего не пишется.
// npm run test:repeat-budkovsky-2912
import assert from 'node:assert/strict';

process.env.BITRIX_WEBHOOK_URL = 'https://bx.mock/rest/1/test';
let calls: { method: string; params: Record<string, unknown> }[] = [];
let status = '4';
globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  const method = String(url).replace(/^.*\/(.+?)\.json$/, '$1');
  const params = JSON.parse(String(init?.body ?? '{}'));
  calls.push({ method, params });
  const json = (result: unknown) => new Response(JSON.stringify({ result }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  if (method === 'tasks.task.get') return json({ task: { id: '42', status, groupId: '118', ufCrmTask: ['D_7'] } });
  if (method === 'crm.deal.get') return json({ ID: '7', CATEGORY_ID: '2', STAGE_ID: 'C2:NEW', STAGE_SEMANTIC_ID: 'P', CONTACT_ID: '1' });
  return json(true);
}) as typeof fetch;

const cfg = await import('../features/repeat-kanban/engine/config');
const { closeDealAsLost } = await import('../features/repeat-kanban/engine/createDeal');
const { rescheduleTask } = await import('../features/repeat-kanban/engine/taskReview');
const { AUTO_DEADLINE_RULE } = await import('../features/repeat-kanban/engine/autoIssueRule');
const { deadlineFor } = await import('../features/repeat-kanban/engine/queue');

// 1. «НЕ ТРОГАТЬ»: причина есть только у такой сделки, стадия не пишется даже у открытой.
assert.equal(cfg.brakReasonsFor('C2:2')[0].value, 'do_not_touch');
assert.ok(!cfg.brakReasonsFor('C2:APOLOGY').some(r => r.value === 'do_not_touch'));
assert.ok(cfg.LOST_STAGES.has('C2:2'));
assert.ok(cfg.brakReasonLabel('do_not_touch') && cfg.brakReasonLabel('expensive') && cfg.brakReasonLabel('мусор') === null && cfg.brakReasonLabel(null) === null);
assert.equal(await closeDealAsLost({ dealId: 7, clientKey: 'c1', reason: 'do_not_touch', comment: null, authorId: null }), 'already_closed');
assert.deepEqual(calls, [], 'в Битрикс не ходили');

// 2. Срок: сданная (4) и в работе (3) — меняется только DEADLINE; закрытая — отказ.
for (const s of ['4', '3']) {
  calls = []; status = s;
  await rescheduleTask({ taskId: 42, dealId: 7, deadline: '2027-01-11T17:50:00+03:00', comment: '', authorId: null });
  assert.deepEqual(calls.map(c => c.method), ['tasks.task.get', 'tasks.task.update'], `срок при статусе ${s}`);
  assert.deepEqual(calls[1].params.fields, { DEADLINE: '2027-01-11T17:50:00+03:00' });
}
calls = []; status = '5';
await assert.rejects(() => rescheduleTask({ taskId: 42, dealId: 7, deadline: '2027-01-11T17:50:00+03:00', comment: '', authorId: null }), /закрыта/);
assert.ok(!calls.some(c => c.method === 'tasks.task.update'));

// 3. Автозадача — на день выдачи по Москве, даже если окно заказчика кончается позже.
const card = { lastDeliveredAt: '2026-12-23T10:00:00Z' } as never;
assert.equal(AUTO_DEADLINE_RULE, 'today');
assert.equal(deadlineFor(AUTO_DEADLINE_RULE, card, Date.parse('2026-12-29T06:05:00Z')), '2026-12-29');
assert.equal(deadlineFor('window', card, Date.parse('2026-12-29T06:05:00Z')), '2027-01-14', 'очередь РОПа — как была');

console.log('OK: правки Будковского 29.12');

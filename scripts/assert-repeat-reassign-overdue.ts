// «Сменить менеджера» у просроченной задачи повторки (17.12, Билтэкс СПб): checkTask в пути замены падал «Задача уже не ждёт
// приёмки» до любой записи в Битрикс. Мок Битрикса — подмена fetch; в боевой Битрикс ничего не пишется.
// npm run test:repeat-reassign-overdue
import assert from 'node:assert/strict';

process.env.BITRIX_WEBHOOK_URL = 'https://bx.mock/rest/1/test';
let calls: string[] = [];
let status = '3';
globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  const method = String(url).replace(/^.*\/(.+?)\.json$/, '$1');
  const params = JSON.parse(String(init?.body ?? '{}'));
  calls.push(method);
  const json = (result: unknown) => new Response(JSON.stringify({ result }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  if (method === 'tasks.task.get') return json({ task: { id: String(params.taskId), status, groupId: '118', ufCrmTask: ['D_279173'] } });
  if (method === 'tasks.task.approve' && status !== '4') return new Response(JSON.stringify({ error: 'ERROR_CORE', error_description: 'нельзя' }), { status: 400 });
  return json(true);
}) as typeof fetch;

const { checkTask, closeReplacedTask } = await import('../features/repeat-kanban/engine/taskReview');
const { withBxTrace } = await import('../features/repeat-kanban/engine/bxTrace');

// 1. Просроченная «в работе» (3) и «ждёт выполнения» (2): замена проходит, приёмка — по-прежнему нет.
for (const s of ['2', '3', '-1']) {
  status = s;
  const t = await checkTask(42, 279173, { allowDone: true, anyStatus: true });
  assert.equal(String(t.status), s, `замена при статусе ${s}`);
  await assert.rejects(() => checkTask(42, 279173, { allowDone: true }), /не ждёт приёмки/, `приёмка при статусе ${s} — отказ, как раньше`);
}
// Чужая сделка — отказ и при замене (защита от отставшей доски).
status = '3';
await assert.rejects(() => checkTask(42, 1, { anyStatus: true }), /другой сделке/);

// 2. Старая просроченная закрывается: complete, затем approve (без контроля постановщика approve может отказать — не ошибка).
calls = []; status = '3';
const { run, calls: traced } = withBxTrace(() => closeReplacedTask({ taskId: 42, authorId: null, newTaskId: 43, newDealId: 279173, reopened: false, reason: 'заказчик передан другому менеджеру' }));
assert.equal(await run, true, 'старая задача закрыта');
assert.deepEqual(calls.slice(0, 3), ['tasks.task.get', 'tasks.task.complete', 'tasks.task.approve']);

// 3. Журнал вызовов действия: имена методов, отказ Битрикса — с «!».
assert.deepEqual(traced.slice(0, 3), ['tasks.task.get', 'tasks.task.complete', 'tasks.task.approve!']);

console.log('OK: repeat reassign overdue');

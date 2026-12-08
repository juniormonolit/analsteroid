// Кэш /api/reports/run (задача 08.12): ключ не зависит от порядка полей, LRU/TTL, склейка
// одинаковых запусков, «Обновить» не затирается старым расчётом, семафор отчёта. БД не нужна.
import assert from 'node:assert/strict';
process.env.REPORTS_CACHE_MAX_ENTRIES = '3';
const c = await import('../lib/reports/runCache.ts');
const { createLimiter } = await import('../lib/reports/runLimiter.ts');
const { RunProfile } = await import('../lib/reports/runProfile.ts');

// Ключ: порядок полей и Set не влияют, значения — влияют.
assert.equal(c.hashKey({ a: 1, b: [1, 2], s: new Set(['y', 'x']) }), c.hashKey({ s: new Set(['x', 'y']), b: [1, 2], a: 1 }));
assert.notEqual(c.hashKey({ a: 1, b: [1, 2] }), c.hashKey({ a: 1, b: [2, 1] }));
assert.notEqual(c.hashKey({ scope: { kind: 'depts', managerIds: new Set(['1']) } }), c.hashKey({ scope: { kind: 'depts', managerIds: new Set(['2']) } }));

// Склейка: второй ждёт первый, получает тот же результат.
c.clearRunCache();
const f = c.beginFlight('k1');
const waiting = c.inflight('k1');
assert.ok(waiting);
f.resolve({ body: '{"rows":[1]}', meta: { batch: { size: 5 } } }, 60_000);
assert.deepEqual(await waiting, { body: '{"rows":[1]}', meta: { batch: { size: 5 } } });
assert.equal(c.inflight('k1'), null);
assert.equal(c.getCached('k1')?.body, '{"rows":[1]}');

// Сбой: ждущие получают null (считают сами), в кэш ничего.
const f2 = c.beginFlight('k2');
const w2 = c.inflight('k2')!;
f2.abandon();
f2.resolve({ body: '{}' }, 60_000); // после abandon — no-op
assert.equal(await w2, null);
assert.equal(c.getCached('k2'), null);

// TTL.
const f3 = c.beginFlight('k3');
f3.resolve({ body: '{"x":1}' }, -1);
assert.equal(c.getCached('k3'), null);

// LRU: 3 записи максимум, вытесняется давно не читанная.
c.clearRunCache();
for (const k of ['a', 'b', 'c']) c.beginFlight(k).resolve({ body: `{"k":"${k}"}` }, 60_000);
c.getCached('a'); // a — свежая
c.beginFlight('d').resolve({ body: '{"k":"d"}' }, 60_000);
assert.equal(c.getCached('b'), null);
assert.ok(c.getCached('a') && c.getCached('c') && c.getCached('d'));
assert.equal(c.cacheStats().entries, 3);

// «Обновить» стартовал позже старого расчёта и закончил раньше — старый не затирает.
c.clearRunCache();
const old = c.beginFlight('r');
await new Promise(r => setTimeout(r, 5));
const fresh = c.beginFlight('r');
fresh.resolve({ body: '{"v":"new"}' }, 60_000);
old.resolve({ body: '{"v":"old"}' }, 60_000);
assert.equal(c.getCached('r')?.body, '{"v":"new"}');

// Семафор: не больше N одновременно, порядок результатов сохранён, ошибка — у своего вызова.
const prof = new RunProfile();
const lim = createLimiter(2, prof);
let active = 0, peak = 0;
const job = (v: number) => lim(async () => {
  active++; peak = Math.max(peak, active);
  await new Promise(r => setTimeout(r, 10));
  active--;
  if (v === 3) throw new Error('boom');
  return v;
});
const res = await Promise.allSettled([1, 2, 3, 4, 5].map(job));
assert.equal(peak, 2);
assert.deepEqual(res.map(r => r.status === 'fulfilled' ? r.value : 'err'), [1, 2, 'err', 4, 5]);
assert.ok(prof.queueWaitMs > 0);

// analyticsDb() внутри контекста отчёта: свой пул отчётов, query через ограничитель, ожидание пула в замерах,
// соединение возвращается (при ошибке SQL — выбрасывается, как в pg-pool). Пул — подделка.
process.env.SA_PG_USER = 'x';
process.env.REPORTS_PG_POOL_MAX = '12'; // пул отчётов включается только явно
let poolActive = 0, poolPeak = 0;
const released: (string | undefined)[] = [];
// Общий SA-пул — для фона; внутри отчёта к нему обращаться нельзя (у отчётов свой пул).
(globalThis as Record<string, unknown>).__analsteroidSaPool = {
  query: async () => { throw new Error('вне контекста — общий пул'); },
  connect: async () => { throw new Error('отчёт не должен брать соединения общего пула'); },
  on() {},
};
(globalThis as Record<string, unknown>).__analsteroidReportsPool = {
  query: async () => { throw new Error('пул отчётов — только через connect'); },
  connect: async () => {
    await new Promise(r => setTimeout(r, 2));
    return {
      query: async (sql: string) => {
        poolActive++; poolPeak = Math.max(poolPeak, poolActive);
        await new Promise(r => setTimeout(r, 10));
        poolActive--;
        if (sql === 'bad') throw new Error('syntax');
        return { rows: [{ sql }] };
      },
      release: (err?: Error) => { released.push(err?.message); },
    };
  },
  on() {},
};
const { analyticsDb } = await import('../lib/db/clients.ts');
const { reportDbContext } = await import('../lib/db/reportContext.ts');
const prof2 = new RunProfile();
const results = await reportDbContext.run({ limit: createLimiter(3, prof2), stats: prof2 }, () =>
  Promise.allSettled(['a', 'b', 'bad', 'c', 'd', 'e'].map(q => analyticsDb().query(q))));
assert.equal(poolPeak, 3);
assert.deepEqual(results.map(r => r.status === 'fulfilled' ? (r.value as { rows: { sql: string }[] }).rows[0].sql : 'err'), ['a', 'b', 'err', 'c', 'd', 'e']);
assert.equal(released.length, 6);
assert.deepEqual(released.filter(Boolean), ['syntax']);
assert.ok(prof2.poolWaitMs > 0);
await assert.rejects(analyticsDb().query('x') as Promise<unknown>, /вне контекста — общий пул/); // без контекста — общий SA-пул

console.log('OK report run cache + limiter + report db context');
process.exit(0);

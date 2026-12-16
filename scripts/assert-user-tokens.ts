// Продление токена сотрудника (16.12, «вход в Битрикс устарел»): одновременные запросы не теряют refresh-токен.
// STUB_REDIS=1 npm run test:user-tokens — Redis в памяти, oauth.bitrix.info подменён, сети нет.
import assert from 'node:assert/strict';
import { userAccessToken } from '../lib/bitrix/userTokens';

const mem = (globalThis as unknown as { __redis: Map<string, string> }).__redis;
process.env.BITRIX_APP_CLIENT_ID = 'cid'; process.env.BITRIX_APP_CLIENT_SECRET = 'sec';
let calls = 0;
let used = new Set<string>();
globalThis.fetch = (async (input: URL | string) => {
  calls++;
  const rt = new URL(String(input)).searchParams.get('refresh_token')!;
  await new Promise(r => setTimeout(r, 30));
  if (used.has(rt)) return new Response(JSON.stringify({ error: 'invalid_grant' }));   // refresh одноразовый
  used.add(rt);
  return new Response(JSON.stringify({ access_token: `A-${rt}`, refresh_token: `${rt}+`, expires_in: 3600, user_id: 77 }));
}) as typeof fetch;

// 1. Три одновременных запроса без access — одно продление, у всех один токен, новый refresh на месте.
mem.clear(); mem.set('bxuser:refresh:77', 'R1');
const got = await Promise.all([userAccessToken('77'), userAccessToken('77'), userAccessToken('77')]);
assert.deepEqual(got, ['A-R1', 'A-R1', 'A-R1']);
assert.equal(calls, 1, 'одно продление на сотрудника');
assert.equal(mem.get('bxuser:refresh:77'), 'R1+', 'новый refresh сохранён, не стёрт');
assert.equal(await userAccessToken('77'), 'A-R1', 'дальше — из кэша');
assert.equal(calls, 1);

// 2. invalid_grant, а пару тем временем обновили (вход из Битрикса) — не стираем новую.
mem.clear(); mem.set('bxuser:refresh:77', 'R1'); calls = 0;
const orig = globalThis.fetch;
globalThis.fetch = (async (input: URL | string) => {
  const r = await orig(input);
  mem.set('bxuser:refresh:77', 'FRESH');   // за время запроса пришёл новый вход
  return r;
}) as typeof fetch;
assert.equal(await userAccessToken('77'), null, 'R1 уже использован — продлить нечем');
assert.equal(mem.get('bxuser:refresh:77'), 'FRESH', 'чужую свежую пару не стёрли');
globalThis.fetch = orig;

// 3. Честный invalid_grant (токен отозван) — старый refresh стираем, чтобы не долбить Битрикс.
mem.clear(); mem.set('bxuser:refresh:77', 'R1');
assert.equal(await userAccessToken('77'), null);
assert.equal(mem.has('bxuser:refresh:77'), false);

// 4. Без ключей приложения — null, в Битрикс не ходим.
delete process.env.BITRIX_APP_CLIENT_ID; mem.clear(); mem.set('bxuser:refresh:77', 'R9'); calls = 0;
assert.equal(await userAccessToken('77'), null); assert.equal(calls, 0);
console.log('assert-user-tokens: OK');

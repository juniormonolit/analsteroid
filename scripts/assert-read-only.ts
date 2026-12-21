// Режим «только чтение» (роль «Маркетолог», 21.12): реальный proxy.ts, БД — заглушка scripts/test-stubs.
// Проверяет: read-only сессия получает 403 на мутирующий роут вне белого списка и проходит на POST-отчёт;
// обычная сессия и запрос без cookie не трогаются; GET всегда проходит; роль из миграции 337 — валидные ключи.
// Запуск: npm run test:read-only
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { NextRequest } from 'next/server';
import { stub } from './test-stubs/state.ts';

const { proxy } = await import('../proxy.ts');
const { clearReadOnlyCache } = await import('../lib/auth/readOnlyLookup.ts');
const { isReadOnlyAllowed, isReadOnlySession, READ_ONLY_MESSAGE } = await import('../lib/auth/readOnly.ts');
const { sanitizePermissions, PERM_SECTIONS } = await import('../lib/auth/perms.ts');

// Токен → read-only? (как отвечает SQL isReadOnlyToken)
const RO_TOKENS = new Set(['tok-marketer']);
stub().query = (sql, params) => {
  if (sql.includes('user_sessions')) return { rows: [{ ro: RO_TOKENS.has(String(params[0])) }] };
  return { rows: [] };
};

const req = (path: string, method: string, token?: string) => new NextRequest(new URL(path, 'http://localhost'), {
  method,
  headers: { 'content-type': 'application/json', ...(token ? { cookie: `as_session=${token}` } : {}) },
  body: method === 'GET' ? undefined : '{}',
});
const passes = (res: Response) => res.status === 200 && res.headers.get('x-middleware-next') === '1';

clearReadOnlyCache();

// 1. Читатель: мутирующий роут вне белого списка → 403 с понятным текстом.
for (const [path, method] of [
  ['/api/admin/roles', 'POST'], ['/api/plans/ivanov/2026-12', 'PUT'], ['/api/repeat-kanban', 'POST'],
  ['/api/tasker/tasks/42', 'PATCH'], ['/api/tasker/tasks', 'POST'], ['/api/big-deals-kanban/task/7/note', 'PUT'],
  ['/api/offload/close', 'POST'], ['/api/templates', 'POST'], ['/api/settings/feature-flags', 'PUT'],
  ['/api/reports/run', 'DELETE'],
] as [string, string][]) {
  const res = await proxy(req(path, method, 'tok-marketer'));
  assert.equal(res.status, 403, `${method} ${path} → ${res.status}`);
  const j = await res.json() as { error: string; readOnly: boolean };
  assert.equal(j.error, READ_ONLY_MESSAGE);
  assert.equal(j.readOnly, true);
  assert.equal(res.headers.get('x-read-only'), '1');
}

// 2. Читатель: POST-отчёты и личное — проходят (до роута).
for (const [path, method] of [
  ['/api/reports/run', 'POST'], ['/api/reports/by-periods', 'POST'], ['/api/charts/stage-survival/deals', 'POST'],
  ['/api/manager-card/plan-fact', 'POST'], ['/api/my-report', 'POST'], ['/api/auth/logout', 'POST'],
  ['/api/me/theme', 'PATCH'], ['/api/saved-reports', 'POST'], ['/api/saved-reports/5', 'DELETE'],
  ['/api/tasker/tasks/42/seen', 'POST'], ['/api/big-deals-kanban/task/7/seen', 'POST'], ['/api/notifications', 'PATCH'],
  ['/api/bitrix/events', 'POST'], ['/api/activity/beat', 'POST'],
] as [string, string][]) {
  const res = await proxy(req(path, method, 'tok-marketer'));
  assert.ok(passes(res), `${method} ${path} → ${res.status}`);
}

// 3. GET читателю — всегда; обычная сессия и запрос без cookie — не трогаем.
assert.ok(passes(await proxy(req('/api/admin/roles', 'GET', 'tok-marketer'))));
assert.ok(passes(await proxy(req('/api/admin/roles', 'POST', 'tok-admin'))), 'обычная сессия');
assert.ok(passes(await proxy(req('/api/admin/roles', 'POST'))), 'без cookie — решает роут (401)');

// 4. Кэш: повтор того же токена без похода в БД.
const before = stub().queries.length;
await proxy(req('/api/admin/roles', 'POST', 'tok-marketer'));
assert.equal(stub().queries.length, before, 'повтор — из кэша');

// 5. Белый список: границы сегментов и методы.
assert.equal(isReadOnlyAllowed('/api/reports-x', 'POST'), false, 'префикс — по сегменту');
assert.equal(isReadOnlyAllowed('/api/notifications', 'POST'), false, 'notifications — только PATCH');
assert.equal(isReadOnlyAllowed('/api/offload/close', 'POST'), false);
assert.equal(isReadOnlyAllowed('/api/reports/run/', 'POST'), true, 'хвостовой слэш');

// 6. Суперадмин не бывает read-only.
assert.equal(isReadOnlySession({ isSuperadmin: true, permissions: ['role.read_only'] }), false);
assert.equal(isReadOnlySession({ isSuperadmin: false, permissions: ['role.read_only'] }), true);

// 7. Миграция 337: все ключи из каталога; разделы — все, кроме трёх редакторских/персональных.
const sql = fs.readFileSync(new URL('../migrations/337_role_marketer_read_only.sql', import.meta.url), 'utf8');
const arr = sql.slice(sql.indexOf('ARRAY['), sql.indexOf('])'));
const keys = [...arr.matchAll(/'([a-z_.*]+)'/g)].map((m) => m[1]);
assert.deepEqual(sanitizePermissions(keys).sort(), [...new Set(keys)].sort(), 'неизвестные ключи в миграции');
const excluded = new Set(['section.settings', 'section.employees_edit', 'section.rop_kanban_pilot']);
const expectedSections = PERM_SECTIONS.map((p) => p.key).filter((k) => !excluded.has(k)).sort();
assert.deepEqual(keys.filter((k) => k.startsWith('section.')).sort(), expectedSections, 'разделы роли');
assert.ok(keys.includes('role.read_only'));
assert.ok(!keys.some((k) => k.startsWith('action.') && !['action.rop_today.full_access', 'action.big_brother_rop', 'action.subscriptions.view_all'].includes(k)), 'только смотровые action.*');

console.log('read-only: ok');

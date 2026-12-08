// Белый список целевого пути входа из приложения Битрикса (08.12, тесты менеджеров): «открыть тест» ведёт
// через приложение на портале с params[to]; путь — недоверенный ввод, открытого редиректа быть не должно.
// Запуск: npm run test:bx-app-target
import assert from 'node:assert/strict';
import { safeAppTarget, portalAppUrl } from '../lib/bitrix/appTarget.ts';

// ── разрешено ──
for (const ok of ['/profile/tests', '/profile/tests/123', '/profile/tests/a1-B_2']) {
  assert.equal(safeAppTarget(ok), ok, `разрешён ${ok}`);
}

// ── запрещено: чужие хосты, схемы, обход через кодировки/слэши, чужие разделы, query/hash ──
const bad: unknown[] = [
  undefined, null, 42, {}, ['/profile/tests/1'], '',
  'https://evil.example/profile/tests/1', '//evil.example/profile/tests/1', '/\\evil.example',
  'javascript:alert(1)', 'profile/tests/1', '/profile/tests/', '/profile/tests/1/',
  '/profile/tests/../../settings', '/profile/tests/%2e%2e', '/profile/tests/1%0d%0aSet-Cookie:x',
  '/profile/tests/1?x=1', '/profile/tests/1#x', '/profile/tests/1 2', '/profile/tests\\1',
  '/profile', '/profile/testsX', '/profile/tests-1', '/settings', '/api/bitrix/enter',
  '/profile/tests/' + 'a'.repeat(65), '/profile/tests/тест',
];
for (const b of bad) assert.equal(safeAppTarget(b), null, `запрещён ${JSON.stringify(b)}`);

// ── адрес приложения на портале ──
const P = 'https://portal.example';
assert.equal(portalAppUrl(P, '17', '/profile/tests/5'), `${P}/marketplace/app/17/?params%5Bto%5D=%2Fprofile%2Ftests%2F5`);
assert.equal(new URL(portalAppUrl(P, '17', '/profile/tests/5')!).searchParams.get('params[to]'), '/profile/tests/5');
assert.equal(portalAppUrl(P, '17', 'https://evil.example'), `${P}/marketplace/app/17/`, 'чужой путь — просто приложение, без params');
assert.equal(portalAppUrl(P, '17', null), `${P}/marketplace/app/17/`);
assert.equal(portalAppUrl(null, '17', '/profile/tests/5'), null, 'нет портала — нет ссылки');
assert.equal(portalAppUrl(P, null, '/profile/tests/5'), null, 'нет ID приложения — нет ссылки');

console.log('assert-bx-app-target: OK');

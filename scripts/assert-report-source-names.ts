// Названия источников (сайты и телефоны) видят только те, кому открыты отчёты по источникам
// (ревью 14199): без прав их нет ни в ответе, ни в поиске, ни в клиентском бандле.
// Запуск: npm run test:report-project-filter
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stub } from './test-stubs/state.ts';

const { GET } = await import('../app/api/catalog/source-names/route');
const { createProjectSearch } = await import('../lib/marketing/projectSearch');

const catalog = [{ source_id: '455', name: 'zhbi77.ru из справочника' }];
async function namesFor(session: unknown) {
  stub().session = session;
  const res = await GET();
  return { status: res.status, body: await res.json() as { names?: Record<string, string> } };
}
const found = (names: Record<string, string>, q: string) => createProjectSearch(catalog, names)(q).map(f => f.project.value);
const user = (roleName: string | null, isSuperadmin = false) => ({ id: 'u', isSuperadmin, roleName, bitrixUserId: '10' });

for (const session of [user(null, true), user('Администратор'), user('Маркетолог')]) {
  const { body } = await namesFor(session);
  assert.ok(Object.values(body.names!).some(n => n.includes('zhbi77')), session.roleName ?? 'супер-админ');
  assert.ok(found(body.names!, '74951087596').includes('monolit-zhbi77-seo-msk'));
}
for (const role of ['МОП', 'РОП', 'Директор', 'Пользователь', null]) {
  const { status, body } = await namesFor(user(role));
  assert.equal(status, 200);
  assert.deepEqual(body, { names: {} }, String(role));
  // Ни из файла, ни из справочника; по названию проекта поиск работает.
  assert.deepEqual(found(body.names!, '74951087596'), [], String(role));
  assert.ok(found(body.names!, 'монолит').includes('monolit-zhbi77-seo-msk'));
  assert.ok(createProjectSearch(catalog, body.names!)('монолит').every(f => !f.sources));
}
const anonymous = await namesFor(null);
assert.equal(anonymous.status, 401);
assert.equal(anonymous.body.names, undefined);

// Файл с названиями импортирует только серверная ручка.
const importers = ['app', 'features', 'lib', 'components'].flatMap(dir =>
  (readdirSync(dir, { recursive: true }) as string[])
    .filter(f => /\.tsx?$/.test(f))
    .map(f => join(dir, f))
    .filter(f => /(from\s+|import\(\s*)['"][^'"]*sourceNamesData['"]/.test(readFileSync(f, 'utf8'))));
assert.deepEqual(importers, ['app/api/catalog/source-names/route.ts']);
console.log('report-source-names: ok');

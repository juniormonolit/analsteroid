/**
 * Assert-скрипт: шаблоны ответов логистов — чистые функции, БЕЗ сети и БД.
 *  1. Подстановка плейсхолдеров (render.ts): известные, пустые, неизвестные, повторы, deal_url из deal_id.
 *  2. Чистка входа (validate.ts).
 *  3. Права (access.ts): логист / руководитель своих проектов / all / посторонний.
 *  4. Стартовый набор (defaults.ts) ⇔ сид миграции 314; без телефонов и адресов.
 *
 * Запуск (без правки общего package.json):
 *   node --experimental-strip-types --import ./scripts/ts-resolve-register.mjs features/logist-kanban/engine/templates/assert-templates.ts
 */
import { readFileSync } from 'node:fs';
import { canEditTemplate, canManagePersonal, canManageShared, canUseTemplates, groupIdsDenied, sharedVisibleTo, type TemplateScopeCtx } from './access';
import { DEFAULT_TEMPLATES } from './defaults';
import { renderTemplate, usedPlaceholders } from './render';
import { PLACEHOLDERS } from './types';
import { TemplateError, parseCreate, parseOrder, parsePatch } from './validate';

let failures = 0, passed = 0;
function check(cond: boolean, label: string, extra?: unknown) {
  if (cond) { passed++; console.log(`  ok   ${label}`); } else { failures++; console.error(`  FAIL ${label}`, extra ?? ''); }
}
function throws(fn: () => unknown, label: string, status = 400) {
  try { fn(); check(false, label, 'не бросило'); } catch (e) { check(e instanceof TemplateError && e.status === status, label, e); }
}

console.log('1. Подстановка');
{
  const full = {
    manager_name: 'Иван', deal_id: 123456, product_group: 'Газобетон', volume: '24 м³', address: 'Объект А', logist_name: 'Пётр',
  };
  const r = renderTemplate('{manager_name}, сделка {deal_id} ({deal_url}): {product_group}, {volume}, {address}. {logist_name}', full);
  check(r.text === 'Иван, сделка 123456 (https://td.monolit-crm.ru/crm/deal/details/123456/): Газобетон, 24 м³, Объект А. Пётр', 'все поля', r.text);
  check(r.missing.length === 0, 'missing пуст при полных данных', r.missing);

  const u = renderTemplate('Привет, {client_phone} и {manager_name} {Manager_Name} { deal_id }', { manager_name: 'Иван' });
  check(u.text === 'Привет, {client_phone} и Иван {Manager_Name} { deal_id }', 'неизвестный плейсхолдер — как есть', u.text);
  check(u.missing.length === 0, 'неизвестные не попадают в missing', u.missing);

  const m = renderTemplate('{manager_name}, адрес {address}, ещё раз {address}', { manager_name: '  ', address: null });
  check(m.text === '{manager_name}, адрес {address}, ещё раз {address}', 'известный без данных остаётся', m.text);
  check(m.missing.join(',') === 'manager_name,address', 'missing без повторов, в порядке появления', m.missing);

  check(renderTemplate('{deal_url}', { deal_url: 'https://x/y' }).text === 'https://x/y', 'явный deal_url важнее deal_id');
  check(renderTemplate('{deal_url}', { deal_id: 'abc' }).missing[0] === 'deal_url', 'deal_url не выводится из нечислового id');
  check(renderTemplate('{volume}', { volume: 0 }).text === '0', 'ноль — это значение');
  check(renderTemplate('{volume}', { volume: Number.NaN }).text === '{volume}', 'NaN — нет данных');
  check(renderTemplate('$1 {address} $&', { address: '$& и $1' }).text === '$1 $& и $1 $&', '$-последовательности не ломают замену');
  check(renderTemplate('{{manager_name}}', { manager_name: 'И' }).text === '{И}', 'двойные скобки — подстановка внутри');
  check(usedPlaceholders('{deal_id} {x} {deal_id} {address}').join(',') === 'deal_id,address', 'usedPlaceholders');
  check(PLACEHOLDERS.length === 7, 'семь плейсхолдеров по ТЗ');
}

console.log('2. Чистка входа');
{
  const c = parseCreate({ scope: 'personal', kind: 'result', name: '  Расчёт   готов ', body: 'строка 1  \r\nстрока 2\n\n', groupIds: [5] });
  check(c.name === 'Расчёт готов' && c.body === 'строка 1\nстрока 2' && c.groupIds.length === 0 && c.active, 'personal: чистка и обнуление проектов', c);
  const s = parseCreate({ scope: 'shared', kind: 'question', name: 'Объект', body: 'текст', groupIds: [7, '3', 7], active: false });
  check(s.groupIds.join(',') === '3,7' && s.active === false, 'shared: проекты без повторов, по возрастанию', s);
  throws(() => parseCreate({ scope: 'x', kind: 'result', name: 'aa', body: 'bb' }), 'плохой scope');
  throws(() => parseCreate({ scope: 'shared', kind: 'close', name: 'aa', body: 'bb' }), 'плохой kind');
  throws(() => parseCreate({ scope: 'shared', kind: 'result', name: ' ', body: 'bb' }), 'пустое имя');
  throws(() => parseCreate({ scope: 'shared', kind: 'result', name: 'aa', body: 'x'.repeat(4001) }), 'длинный текст');
  throws(() => parseCreate({ scope: 'shared', kind: 'result', name: 'aa', body: 'bb', groupIds: [0] }), 'плохой проект');
  check(Object.keys(parsePatch({ active: false })).join() === 'active', 'patch: только переданные поля');
  throws(() => parsePatch({}), 'пустой patch');
  throws(() => parsePatch({ active: 'yes' }), 'active не boolean');
  check(parseOrder({ scope: 'shared', ids: [3, '1'] }).ids.join() === '3,1', 'order');
  throws(() => parseOrder({ scope: 'shared', ids: [1, 1] }), 'order с повтором');
}

console.log('3. Права');
{
  const base: TemplateScopeCtx = { me: '10', all: false, groupIds: new Set([1, 2]), isLogist: true, isLogistLead: false };
  const lead: TemplateScopeCtx = { ...base, me: '20', isLogistLead: true };
  const admin: TemplateScopeCtx = { me: null, all: true, groupIds: new Set(), isLogist: false, isLogistLead: true };
  const stranger: TemplateScopeCtx = { me: '30', all: false, groupIds: new Set(), isLogist: false, isLogistLead: false };

  check(canUseTemplates(base) && !canUseTemplates(stranger), 'пользуются логисты, посторонние нет');
  check(!canManageShared(base) && canManageShared(lead) && canManageShared(admin), 'общие ведут руководитель и all');
  check(canManagePersonal(base) && !canManagePersonal(admin), 'личные — только с bitrix id');

  const own = { scope: 'personal' as const, groupIds: [], ownerBitrixId: '10' };
  check(canEditTemplate(base, own) && !canEditTemplate(lead, own) && !canEditTemplate(admin, own), 'личный правит только владелец');
  const global = { scope: 'shared' as const, groupIds: [], ownerBitrixId: null };
  const mine = { scope: 'shared' as const, groupIds: [1], ownerBitrixId: null };
  const mixed = { scope: 'shared' as const, groupIds: [1, 9], ownerBitrixId: null };
  check(!canEditTemplate(base, mine), 'логист не правит общий');
  check(canEditTemplate(lead, mine) && !canEditTemplate(lead, mixed) && !canEditTemplate(lead, global), 'руководитель — только целиком свои проекты');
  check(canEditTemplate(admin, global) && canEditTemplate(admin, mixed), 'all правит любые общие');

  check(groupIdsDenied(lead, 'shared', []) !== null, 'руководитель не делает «для всех проектов»');
  check(groupIdsDenied(lead, 'shared', [1, 9]) !== null && groupIdsDenied(lead, 'shared', [2]) === null, 'руководитель — только свои проекты');
  check(groupIdsDenied(admin, 'shared', []) === null && groupIdsDenied(base, 'personal', []) === null, 'all и личные — без ограничений');

  check(sharedVisibleTo(global, base) && sharedVisibleTo(mine, base) && !sharedVisibleTo({ groupIds: [9] }, base), 'видимость общих по проектам');
  check(sharedVisibleTo({ groupIds: [9] }, admin), 'all видит общие любых проектов');
  check(!sharedVisibleTo(mine, base, 2) && sharedVisibleTo(mine, base, 1) && sharedVisibleTo(global, base, 2), 'окно ответа: по проекту задачи');
}

console.log('4. Стартовый набор');
{
  const sql = readFileSync(new URL('../../../../migrations/314_logist_templates.sql', import.meta.url), 'utf8');
  check(DEFAULT_TEMPLATES.length >= 6 && DEFAULT_TEMPLATES.length <= 10, '6–10 шаблонов', DEFAULT_TEMPLATES.length);
  check(DEFAULT_TEMPLATES.some(t => t.kind === 'question' && /большой/i.test(t.name) && /объект/i.test(t.body)), 'есть «Запрос большой — нужны данные по объекту» (вопрос)');
  check(DEFAULT_TEMPLATES.some(t => t.kind === 'result'), 'есть результаты');
  check(new Set(DEFAULT_TEMPLATES.map(t => t.seedKey)).size === DEFAULT_TEMPLATES.length, 'seed_key уникальны');
  for (const t of DEFAULT_TEMPLATES) {
    check(sql.includes(`'${t.seedKey}')`) && sql.includes(`$tpl$${t.body}$tpl$`) && sql.includes(`$tpl$${t.name}$tpl$`), `сид миграции = defaults: ${t.seedKey}`);
    check(!/\d{3}[\s-]?\d{2}[\s-]?\d{2}/.test(t.body) && !/(ул\.|улица|д\.\s*\d)/i.test(t.body), `без телефонов и адресов: ${t.seedKey}`);
    const unknown = [...t.body.matchAll(/\{([a-z_]+)\}/g)].map(m => m[1]).filter(k => !PLACEHOLDERS.some(p => p.key === k));
    check(!unknown.length, `только известные плейсхолдеры: ${t.seedKey}`, unknown);
    check(t.name.length <= 60 && t.body.length <= 4000, `в лимитах: ${t.seedKey}`);
  }
}

console.log(`\n${passed} ok, ${failures} fail`);
if (failures) process.exit(1);

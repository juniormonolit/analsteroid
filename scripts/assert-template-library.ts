// Тест общей библиотеки шаблонов (план 18.12, миграция 335): чистые функции пикера, подстановки без заказчика и
// отбор шаблонов больших к ленивому переносу. Запуск: npm run test:template-library
import assert from 'node:assert/strict';
import {
  baseTagByName, baseTagFor, filterTemplates, insertText, orderTags, questionLines, suggestByStage,
  type LibTag, type LibTemplate,
} from '../features/templates/engine/library.ts';
import { fillOrStrip, swapManagerName } from '../features/repeat-kanban/engine/templatePlaceholders.ts';
import { bigTemplatesToMigrate } from '../features/templates/engine/repo.ts';
import { DEFAULT_TEMPLATES, TEMPLATES_REV } from '../features/big-deals-kanban/engine/templateDefaults.ts';

let n = 0;
const ok = (name: string, fn: () => void) => { fn(); n++; console.log(`  ✓ ${name}`); };

// Тег по воронке / заказчику.
ok('ЧЛ/ЮЛ по воронке и заказчику', () => {
  assert.equal(baseTagFor({ funnel: 0 }), 'chl');
  assert.equal(baseTagFor({ funnel: 2 }), 'chl');
  assert.equal(baseTagFor({ funnel: 1 }), 'ul');
  assert.equal(baseTagFor({ funnel: 3 }), 'ul');
  assert.equal(baseTagFor({ clientKey: 'k123' }), 'ul');
  assert.equal(baseTagFor({ clientKey: 'c5' }), 'chl');
  assert.equal(baseTagFor({ funnel: 1, clientKey: 'c5' }), 'ul', 'воронка важнее заказчика');
  assert.equal(baseTagFor({ funnel: 7 }), null);
  assert.equal(baseTagFor(null), null);
});

ok('тег по названию (перенос и стартовый набор)', () => {
  assert.equal(baseTagByName('Частные · Есть дешевле'), 'chl');
  assert.equal(baseTagByName('Юрлица · Счёт отправлен'), 'ul');
  assert.equal(baseTagByName('физлица'), 'chl');
  assert.equal(baseTagByName('Пора звонить'), null);
  assert.equal(baseTagByName('Из подтверждённой брони в продажу'), null);
});

ok('вопросы → нумерованный список, старые номера снимаются', () => {
  assert.deepEqual(questionLines('1. Когда закупка?\n\n 2) Счёт?\nЦена'), ['Когда закупка?', 'Счёт?', 'Цена']);
  assert.equal(insertText({ kind: 'questions', body: 'А?\nБ?' }), '1. А?\n2. Б?');
  assert.equal(insertText({ kind: 'text', body: '1. как есть' }), '1. как есть');
});

const tags: LibTag[] = [
  { id: 9, name: 'Мои', kind: 'own', systemKey: null, canEdit: true },
  { id: 3, name: 'Газобетон', kind: 'common', systemKey: null, canEdit: false },
  { id: 2, name: 'ЮЛ', kind: 'base', systemKey: 'ul', canEdit: false },
  { id: 1, name: 'ЧЛ', kind: 'base', systemKey: 'chl', canEdit: false },
];
const tpl = (id: number, name: string, tagIds: number[], body = 'текст'): LibTemplate =>
  ({ id, name, body, kind: 'questions', isPublic: true, owner: 'Монолитика', mine: false, system: true, canEdit: false, sort: id, tagIds, myTagIds: [] });
// Стартовый набор, как его разметит миграция 335 (по названию).
const lib: LibTemplate[] = DEFAULT_TEMPLATES.map((t, i) => {
  const b = baseTagByName(t.name);
  return tpl(100 + i, t.name, b === 'chl' ? [1] : b === 'ul' ? [2] : [], t.questions.join('\n'));
});

ok('порядок тегов: базовые, общие, свои', () => {
  assert.deepEqual(orderTags(tags).map(t => t.kind), ['base', 'base', 'common', 'own']);
});

ok('фильтр по тегу и поиску (ё → е, все слова)', () => {
  const ul = filterTemplates(lib, 2);
  assert.ok(ul.length >= 4 && ul.every(t => t.name.startsWith('Юрлица')));
  assert.deepEqual(filterTemplates(lib, null, 'счет отправлен').map(t => t.name), ['Юрлица · Отправлено КП', 'Юрлица · Счёт отправлен'], 'ищет и в тексте');
  assert.deepEqual(filterTemplates(lib, null, 'созвонился выставления').map(t => t.name), ['Юрлица · Счёт отправлен']);
  assert.deepEqual(filterTemplates(lib, 1, 'счет отправлен'), []);
  assert.equal(filterTemplates(lib, null, '').length, lib.length);
});

// «По стадии» — то же, что старый suggestTemplate у больших (собрание РОПов 18.11).
const best = (stageName: string, funnel: number) => suggestByStage(lib, tags, { stageName, funnel })?.name ?? null;
ok('по стадии: как было у больших', () => {
  assert.equal(best('Отправлено КП', 1), 'Юрлица · Отправлено КП');
  assert.equal(best('Счёт выставлен', 3), 'Юрлица · Счёт отправлен');
  assert.equal(best('Ждём оплату', 1), 'Юрлица · Ждёт оплату');
  assert.equal(best('Есть дешевле', 1), 'Юрлица · Есть дешевле');
  assert.equal(best('Есть дешевле', 0), 'Частные · Есть дешевле');
  assert.equal(best('Созвонился и озвучил', 0), 'Частные · Созвонился и озвучил');
  assert.equal(best('Забронировано', 2), 'Частные · Надо подтвердить');
  assert.equal(best('Подтвержденная бронь', 0), 'Из подтверждённой брони в продажу');
  assert.equal(best('Продано', 0), null);
  assert.equal(suggestByStage(lib, tags, { funnel: 0 }), null);
});

ok('по стадии: аудитория по тегу важнее названия', () => {
  const own = [tpl(1, 'Мой про КП', [2]), tpl(2, 'Мой про КП', [1])];
  assert.equal(suggestByStage(own, tags, { stageName: 'Отправлено КП', funnel: 1 })?.id, 1);
});

ok('подстановки без заказчика: свои убираются аккуратно, чужие {{…}} остаются', () => {
  assert.equal(fillOrStrip('{{Имя менеджера}}, сделай звонок', {}), 'Сделай звонок');
  assert.equal(fillOrStrip('{{Имя менеджера}}, сделай звонок', { manager_first_name: 'Иван' }), 'Иван, сделай звонок');
  assert.equal(fillOrStrip('Звонил {{Менеджер}} вчера', { manager: 'Петров' }), 'Звонил Петров вчера');
  assert.equal(fillOrStrip('Клиент {{Заказчик}} ждёт. {{что-то своё}}', {}), 'Клиент ждёт. {{что-то своё}}');
  assert.equal(fillOrStrip('строка 1\n{{Заказчик}}, привет\nстрока 3', {}), 'строка 1\nПривет\nстрока 3');
});

ok('перенос больших: стартовый набор не дублируется, свои — переносятся', () => {
  assert.deepEqual(bigTemplatesToMigrate(undefined, 1), []);
  assert.deepEqual(bigTemplatesToMigrate(null, 1), []);
  assert.deepEqual(bigTemplatesToMigrate(DEFAULT_TEMPLATES, TEMPLATES_REV), [], 'нетронутый набор — уже общий');
  const mine = [...DEFAULT_TEMPLATES.slice(0, 2), { id: 'u1', name: 'Мой про газобетон', questions: ['Какой объём?', 'Когда объект?'] }];
  assert.deepEqual(bigTemplatesToMigrate(mine, TEMPLATES_REV).map(t => t.id), ['u1']);
  const edited = [{ ...DEFAULT_TEMPLATES[0], questions: [...DEFAULT_TEMPLATES[0].questions, 'Мой вопрос'] }];
  assert.deepEqual(bigTemplatesToMigrate(edited, TEMPLATES_REV).map(t => t.name), [DEFAULT_TEMPLATES[0].name], 'правленый стартовый — свой');
  assert.deepEqual(bigTemplatesToMigrate('мусор', TEMPLATES_REV), []);
});

ok('смена менеджера: его имя в готовом тексте — на имя нового (22.12)', () => {
  const slot = { full: 'manager147', first: 'manager147' }, sofia = { full: 'Софья Захарова', first: 'Софья' }, ivan = { full: 'Иван Петров', first: 'Иван' }, none = { full: '', first: '' };
  const t = '- Здравствуйте, Иван, это manager147 из компании.. Правка РОПа.';
  assert.equal(swapManagerName(t, slot, sofia), '- Здравствуйте, Иван, это Софья Захарова из компании.. Правка РОПа.');
  assert.equal(swapManagerName(swapManagerName(t, slot, sofia), sofia, ivan), '- Здравствуйте, Иван, это Иван Петров из компании.. Правка РОПа.');
  assert.equal(swapManagerName('manager147, сделай звонок', slot, sofia), 'Софья, сделай звонок');
  assert.equal(swapManagerName('Текст\nИван, сделай звонок. Клиента зовут Иван, перезвони', ivan, sofia), 'Текст\nСофья, сделай звонок. Клиента зовут Иван, перезвони');
  assert.equal(swapManagerName('manager1475 и manager147', slot, sofia), 'manager1475 и Софья Захарова', 'не кусок другого имени');
  assert.equal(swapManagerName('Анна, это Анна из отдела, а Анна — заказчик', { full: 'Анна', first: 'Анна' }, sofia), 'Софья, это Софья Захарова из отдела, а Анна — заказчик');
  assert.equal(swapManagerName('Коллега, позвони. Это менеджер из', none, sofia), 'Софья, позвони. Это Софья Захарова из');
  assert.equal(swapManagerName('это Софья Захарова', sofia, none), 'это менеджер');
  assert.equal(swapManagerName('а $& (x)', { full: 'а (x)', first: 'б' }, { full: '$&', first: 'в' }), 'а $& (x)');
  assert.equal(swapManagerName(t, slot, slot), t);
});

console.log(`template-library: ${n} проверок пройдено`);

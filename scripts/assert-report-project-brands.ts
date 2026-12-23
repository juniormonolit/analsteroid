// Фильтр «Проект», бренды (14090): дерево, «весь бренд» в URL и сохранённом отчёте, новый проект
// бренда, прежние ссылки с перечнем проектов. Данные подменяются до загрузки модулей соответствия.
// Запуск: npm run test:report-project-filter
import assert from 'node:assert/strict';
import { BRANDS, PROJECTS, SOURCE_ATTRS, type SourceAttrs } from '../lib/marketing/sourceAttrsData';

// «Новый проект бренда»: появился в данных уже после того, как отчёт с брендом сохранили.
(PROJECTS as Record<string, string>)['zzz-new'] = 'велесарк | Директ | КРД';
(SOURCE_ATTRS as Record<string, SourceAttrs>)['999001'] = ['zzz-new', 'Директ', 'Телефон / звонок'];

const { attrIdSet, sourceIdMatcher } = await import('../lib/marketing/sources');
const { projectBrand, projectName, attrLabel, PROJECT_NAMES } = await import('../lib/marketing/sourceAttrs');
const {
  PROJECT_TREE, expandProjects, compressProjects, searchProjectTree, attrChips, attrToDealFilters, splitDealFilters,
} = await import('../lib/marketing/sourceFilter');

const BRAND = 'brand:velesark';
const node = PROJECT_TREE.find(n => n.value === BRAND)!;
assert.equal(node.label, 'Велесарк');
assert.equal(node.projects.length, 10, 'девять из файла и новый');
const nine = node.projects.map(p => p.value).filter(id => id !== 'zzz-new');

// ── Дерево ──
for (const id of PROJECT_NAMES.keys()) assert.ok(projectBrand(id), `проект без бренда в BRANDS: ${projectName(id)}`);
for (const id of Object.keys(BRANDS)) assert.ok(PROJECT_TREE.some(n => n.value === `brand:${id}`), `бренд без проектов: ${id}`);
assert.equal(PROJECT_TREE.flatMap(n => n.projects).length, PROJECT_NAMES.size + 1, 'каждый проект ровно один раз');
// Регистр не различается.
assert.equal(PROJECT_TREE.filter(n => n.label.toLowerCase() === 'строймаркет').length, 1);
assert.equal(PROJECT_TREE.at(-1)!.value, 'unmapped');

// ── Галочки ──
const ids = node.projects.map(p => p.value);
assert.deepEqual(compressProjects(ids), [BRAND], 'все проекты — хранится бренд');
assert.deepEqual(compressProjects(ids.slice(1)), ids.slice(1), 'часть бренда — перечнем');
assert.deepEqual(expandProjects([BRAND]), ids);
assert.deepEqual(expandProjects(['brand:gone', 'x']), ['brand:gone', 'x'], 'незнакомое не теряется');

// ── Поиск ──
const found = searchProjectTree('велесарк');
assert.deepEqual(found.map(f => [f.node.value, f.shown.length]), [[BRAND, 10]]);
const msk = searchProjectTree('велесарк | seo | мск');
assert.deepEqual([msk.length, msk[0].shown.length, msk[0].node.projects.length], [1, 1, 10], 'галочка бренда — всё равно весь бренд');

// ── Отбор: бренд = объединению своих проектов ──
const codes = [...Object.keys(SOURCE_ATTRS), 'zzz'];
const picks = (...values: string[]) => {
  const matchers = values.map(v => sourceIdMatcher(attrIdSet('project', v, new Map())));
  return [...codes, '__null__'].filter(code => matchers.some(m => m(code)));
};
assert.deepEqual(picks(BRAND), picks(...ids));
assert.ok(picks(BRAND).includes('999001'), 'новый проект попал в сохранённый бренд');
assert.ok(picks('brand:sarafan').includes('__null__'), 'САРАФАН — вместе со сделками без источника');
assert.ok(!picks(BRAND).includes('__null__'));
assert.deepEqual(picks('brand:gone'), []);

// ── Прежняя ссылка с перечнем проектов: тот же результат, новый проект в неё не добавляется ──
// В URL список идёт через запятую (listParam), поэтому запятых в значениях быть не должно.
const old = nine.join(',').split(',');
assert.deepEqual(old, nine);
assert.deepEqual(picks(...old), picks(BRAND).filter(code => code !== '999001'));
assert.ok(PROJECT_TREE.every(n => !n.value.includes(',')));

// ── Сохранённый отчёт и чип ──
const selection = { project: [BRAND], channel: [], kind: [] };
const stored = JSON.parse(JSON.stringify(attrToDealFilters(selection)));
assert.deepEqual(stored, [{ field: 'src_project', op: 'in', value: [BRAND] }]);
assert.deepEqual(splitDealFilters(stored).attr, selection);
assert.deepEqual(attrChips(selection).map(c => c.text), ['Проект: Велесарк']);
assert.equal(attrLabel('project', 'velesark-seo-spb'), 'Велесарк | SEO | СПб');

console.log('report-project-brands: ok');

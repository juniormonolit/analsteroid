// Поиск в фильтре «Проект» (14199): домен, кириллица, телефон, несколько слов, ничего не найдено;
// выбор найденного даёт тот же набор источников, что и выбор из дерева.
// Запуск: npm run test:report-project-filter
import assert from 'node:assert/strict';
import { SOURCE_ATTRS } from '../lib/marketing/sourceAttrsData';
import { SOURCE_NAMES } from '../lib/marketing/sourceNamesData';

const { createProjectSearch, highlightParts, sourceTitle, searchMatcher } = await import('../lib/marketing/projectSearch');
const { PROJECT_TREE, PROJECT_LIST } = await import('../lib/marketing/sourceFilter');
const { attrIdSet, sourceIdMatcher } = await import('../lib/marketing/sources');

const search = createProjectSearch([], SOURCE_NAMES);
const projects = (q: string, find = search) => find(q).map(f => f.project.value);
for (const code of Object.keys(SOURCE_NAMES)) assert.ok(Object.hasOwn(SOURCE_ATTRS, code), `код без соответствия: ${code}`);

// ── Домен ──
const zhbi = search('zhbi77');
assert.ok(projects('zhbi77').includes('monolit-zhbi77-seo-msk'));
assert.ok(zhbi.every(f => f.project.label.startsWith('Монолит')), 'только «Монолит …»');
// Сайт вынесен в название проекта (#14722): по домену он находится сразу, по телефону — по источнику.
assert.equal(zhbi.find(f => f.project.value === 'monolit-zhbi77-seo-msk')!.sources, undefined);
const msk = search('74951087596').find(f => f.project.value === 'monolit-zhbi77-seo-msk')!;
assert.ok(msk.sources!.every(n => n.includes('zhbi77.ru')), 'виден совпавший источник');
for (const q of ['ZHBI77', 'https://zhbi77.ru/', 'www.zhbi77.ru', '  zhbi77.ru//  ', 'hbi77']) {
  assert.deepEqual(projects(q), projects('zhbi77'), q);
}

// ── Телефон ──
for (const q of ['74951087596', '8 (495) 108-75-96', '+7 495 108 75 96', '1087596']) {
  assert.ok(projects(q).includes('monolit-zhbi77-seo-msk'), q);
}

// ── Бренд и кириллица: как раньше, точные совпадения первыми ──
const monolit = projects('монолит');
for (const p of PROJECT_TREE.find(n => n.value === 'brand:monolit')!.projects) assert.ok(monolit.includes(p.value));
assert.equal(search('монолит')[0].sources, undefined);
for (const p of PROJECT_LIST) assert.ok(projects(p.label).includes(p.value), p.label);
for (const q of ['монолит', 'жби', 'мск', 'бетон']) {
  const bySource = search(q).map(f => !!f.sources);
  assert.deepEqual(bySource, [...bySource].sort((a, b) => Number(a) - Number(b)), `найденные по источнику — после: ${q}`);
}

// ── Несколько слов: нужны все ──
const two = search('жби мск');
assert.ok(two.length > 0);
assert.deepEqual(projects('  ЖБИ    МСК '), projects('жби мск'));
assert.deepEqual(projects('мск жби').sort(), projects('жби мск').sort());
assert.ok(projects('zhbi77 почта').includes('monolit-zhbi77-seo-msk'), 'слова из названия источника');
assert.ok(projects('zhbi77 seo мск').includes('monolit-zhbi77-seo-msk'), 'источник и проект вместе');
assert.deepEqual(projects('zhbi77 велесарк'), []);

// ── Ничего не найдено и пустой запрос ──
assert.deepEqual(search('qqqzzz'), []);
assert.deepEqual(search('000000000000'), []);
assert.equal(search('   ').length, PROJECT_LIST.length);
assert.ok(!searchMatcher('qqq').text('Монолит'));

// #14722: «Монобетон» находится и по названию, и по телефону из прежнего названия источника.
for (const q of ['монобетон', '4951084639', '8 (495) 108-46-39']) assert.deepEqual(projects(q), ['monobeton-seo-msk'], q);

// #14632: по домену и телефону находится «ТД Монолит МСК».
for (const q of ['msk.monolit.shop', '74951332768']) assert.deepEqual(projects(q), ['td-monolit-seo-msk'], q);

// ── Выбор найденного = выбор из дерева ──
const codes = [...Object.keys(SOURCE_ATTRS), 'new-wappi', '__null__'];
const catalog = [{ source_id: 'new-wappi', name: 'Wappi новый канал' }, { source_id: '455', name: 'zhbi77.ru переименован' }];
const catalogMap = new Map(catalog.map(c => [c.source_id, { name: c.name }])) as Parameters<typeof attrIdSet>[2];
const withCatalog = createProjectSearch(catalog, SOURCE_NAMES);
assert.ok(projects('wappi', withCatalog).includes('sarafan'), 'новый источник из справочника');
for (const q of ['zhbi77', 'wappi', 'жби мск']) {
  for (const { project, sources } of withCatalog(q)) {
    const picked = codes.filter(sourceIdMatcher(attrIdSet('project', project.value, catalogMap)));
    for (const name of sources ?? []) {
      const own = [...Object.entries(SOURCE_NAMES), ...catalog.map(c => [c.source_id, c.name])].filter(([, n]) => n === name);
      assert.ok(own.some(([code]) => picked.includes(code)), `${q}: «${name}» не входит в ${project.label}`);
    }
  }
}

// ── Строка под проектом и подсветка ──
assert.equal(sourceTitle('https://www.zhbi77.ru/ - Почта'), 'zhbi77.ru - Почта');
const hits = (text: string, q: string) => highlightParts(text, q).filter(p => p.hit).map(p => p.text);
assert.deepEqual(hits('zhbi77.ru - Монолит (МСК)', 'ZHBI77 мск'), ['zhbi77', 'МСК']);
assert.deepEqual(hits('zhbi77.ru - 74951087596', '8 495 108-75-96'), ['74951087596']);
assert.equal(highlightParts('Монолит', '').map(p => p.text).join(''), 'Монолит');


// «Применить» без правок не переставляет значения в URL.
const { applyProjects, expandProjects } = await import('../lib/marketing/sourceFilter');
for (const previous of [['velesark-seo-spb', 'monolit-seo-msk'], ['monolit-zhbi77-seo-msk', 'brand:velesark'], ['нет-такого', 'monolit-seo-msk'], []]) {
  assert.deepEqual(applyProjects(previous, expandProjects(previous)), previous);
}

console.log('report-project-search: ok', {
  zhbi77: projects('zhbi77'), 'жби мск': search('жби мск').map(f => f.project.label),
  'велесарк спб сео': search('велесарк спб сео').map(f => f.project.label),
});

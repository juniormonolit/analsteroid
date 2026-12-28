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
  PROJECT_TREE, PROJECT_LIST, expandProjects, applyProjects, projectSummary, attrChips, attrToDealFilters, splitDealFilters,
} = await import('../lib/marketing/sourceFilter');

const { createProjectSearch } = await import('../lib/marketing/projectSearch');
const { SOURCE_NAMES } = await import('../lib/marketing/sourceNamesData');
const searchProjectTree = createProjectSearch([], SOURCE_NAMES);

const BRAND = 'brand:velesark';
const node = PROJECT_TREE.find(n => n.value === BRAND)!;
assert.equal(node.label, 'Велесарк');
assert.equal(node.projects.length, 12, 'девять из файла, «SEO ФИД» и «Директ МО» (#14919) и новый');
const nine = node.projects.map(p => p.value).filter(id => id !== 'zzz-new');

// ── Дерево ──
for (const id of PROJECT_NAMES.keys()) assert.ok(projectBrand(id), `проект без бренда в BRANDS: ${projectName(id)}`);
for (const id of Object.keys(BRANDS)) assert.ok(PROJECT_TREE.some(n => n.value === `brand:${id}`), `бренд без проектов: ${id}`);
assert.equal(PROJECT_TREE.flatMap(n => n.projects).length, PROJECT_NAMES.size + 1, 'каждый проект ровно один раз');
// Регистр не различается.
assert.equal(PROJECT_TREE.filter(n => n.label.toLowerCase() === 'строймаркет').length, 1);
assert.equal(PROJECT_TREE.at(-1)!.value, 'unmapped');

// ── Плоский список и галочки ──
const ids = node.projects.map(p => p.value);
assert.equal(PROJECT_LIST.length, PROJECT_NAMES.size + 1, 'каждый проект — отдельная строка');
const titles = PROJECT_LIST.map(p => p.label);
for (const t of ['Велесарк · СПб · SEO', 'Велесарк · МСК · SEO']) assert.ok(titles.includes(t), t);
const rows = PROJECT_LIST.flatMap((p, i) => ids.includes(p.value) ? [i] : []);
assert.equal(rows.at(-1)! - rows[0], ids.length - 1, 'проекты бренда стоят рядом');
assert.deepEqual(expandProjects([BRAND]).sort(), [...ids].sort());
assert.deepEqual(expandProjects(['brand:gone', 'x']), ['brand:gone', 'x'], 'незнакомое не теряется');
assert.deepEqual(applyProjects([], ids), ids, 'новый выбор всех городов — перечнем, не брендом');
assert.deepEqual(applyProjects([BRAND], ids), [BRAND], 'старая ссылка без изменений');
assert.deepEqual(applyProjects([BRAND], ids.slice(1)), ids.slice(1), 'сняли один — остаётся перечень');
assert.deepEqual(applyProjects([BRAND], [...ids, 'sarafan']), [BRAND, 'sarafan']);

// ── Поиск ──
const spb = searchProjectTree('велесарк спб сео');
assert.equal(spb[0].project.label, 'Велесарк · СПб · SEO');
assert.ok(spb.every(f => f.project.label.startsWith('Велесарк · СПб · ')), 'другие города не попали');
for (const q of ['Велесарк СПБ СЕО', 'велесарк питер seo', 'seo спб велесарк', 'Велесарк · СПб · SEO']) {
  assert.deepEqual(searchProjectTree(q).map(f => f.project.value), spb.map(f => f.project.value), q);
}
for (const [q, title] of [['велесарк москва сео', 'Велесарк · МСК · SEO'], ['велесарк краснодар', 'Велесарк · КРД · SEO']]) {
  assert.ok(searchProjectTree(q).some(f => f.project.label === title), q);
}
assert.equal(searchProjectTree('велесарк').filter(f => !f.sources).length, ids.length);

// ── Отбор: бренд = объединению своих проектов ──
const codes = [...Object.keys(SOURCE_ATTRS), 'zzz'];
const picks = (...values: string[]) => {
  const matchers = values.map(v => sourceIdMatcher(attrIdSet('project', v, new Map())));
  return [...codes, '__null__'].filter(code => matchers.some(m => m(code)));
};
assert.deepEqual(picks(BRAND), picks(...ids));
// Старая ссылка с брендом: для каждого бренда тот же набор источников, что и перечень проектов.
for (const n of PROJECT_TREE) assert.deepEqual(picks(n.value), picks(...expandProjects([n.value])), n.label);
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
const chips = attrChips(selection).map(c => c.text);
assert.equal(chips.length, ids.length, 'бренд из старой ссылки показан отдельными проектами');
assert.ok(chips.includes('Проект: Велесарк · СПб · SEO'));

// ── Подпись кнопки ──
assert.equal(projectSummary([]), null);
assert.deepEqual(projectSummary(['velesark-seo-spb']), { main: 'Велесарк · СПб · SEO', more: '', full: 'Велесарк · СПб · SEO' });
const two = projectSummary(['velesark-seo-spb', 'velesark-seo-msk'])!;
assert.equal(two.main + two.more, 'Велесарк · МСК · SEO +1');
assert.equal(projectSummary([BRAND])!.more, ` +${ids.length - 1}`);
assert.equal(projectSummary([BRAND])!.full.split('\n').length, ids.length);
assert.equal(attrLabel('project', 'velesark-seo-spb'), 'Велесарк | SEO | СПб');

console.log('report-project-brands: ok');

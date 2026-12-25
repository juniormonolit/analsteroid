// Разрез «Проект» (задача 14085): правила соответствия и условия отбора сделок.
import assert from 'node:assert/strict';
import { sourceAttrs, sourceProject, sourceAttr, projectName, attrRowId, splitAttrRowId, isAttrGrouping, UNMAPPED_LABEL, PROJECT_NAMES, ATTR_ANY, projectBrand } from '../lib/marketing/sourceAttrs';
import { SOURCE_ATTRS, PROJECTS, MONOLIT_SPLITS } from '../lib/marketing/sourceAttrsData';
import { SOURCE_NAMES } from '../lib/marketing/sourceNamesData';
import { expandProjects } from '../lib/marketing/sourceFilter';
import { sourceIdsWhere, sourceIdMatcher, attrIdSet, dimensionWhere } from '../lib/marketing/sources';
import { MARKETING_PRESETS } from '../lib/marketing/presets';

assert.equal(Object.keys(MARKETING_PRESETS)[0], 'projects', 'отчёт первый в «Маркетинге»');

const project = (id: string | null, name?: string) => projectName(sourceProject(id, name));
assert.equal(sourceProject('255'), 'monolit-region-seo-spb', 'в URL и сохранённых отчётах — id, не номер строки');
assert.equal(project('255'), 'Монолит Регион | SEO | СПб');
assert.equal(project('JIVO AI'), 'JIVO A', 'JIVO A отдельно от САРАФАН');
for (const code of ['CALL', 'RECOMMENDATION', '6714', '']) assert.equal(sourceProject(code), 'sarafan', code);
assert.equal(sourceProject('999|NEW', 'MAX Wappi: manager1'), 'sarafan', 'новый Wappi');
assert.equal(project('999999', 'Номер свободный'), 'Свободный - не занятый источник');
assert.equal(project('999999', 'Новый сайт'), UNMAPPED_LABEL);
// Совсем без источника — САРАФАН (решение Стаса 23.12); заполненный неизвестный — «Не разнесено».
assert.equal(sourceProject(null), 'sarafan');
assert.equal(sourceAttr('channel', null), 'САРАФАН');
assert.equal(sourceAttr('kind', undefined), 'Единый источник САРАФАН');
assert.equal(sourceProject('999999'), 'unmapped');
// Все коды соответствия ведут в существующий проект.
for (const [code, [pid]] of Object.entries(SOURCE_ATTRS)) {
  assert.ok(Object.hasOwn(PROJECTS, pid), code);
  assert.ok(PROJECT_NAMES.has(sourceProject(code)), code);
}
// Различия только регистром букв — один проект (решение Стаса 23.12); других склеек нет.
assert.equal(PROJECT_NAMES.size, 216);
// #14722: 257 — «Монобетон», а не «Монолит МСК»; остальные его источники на месте.
assert.equal(project('257'), 'Монобетон | SEO | МСК');
assert.equal(sourceProject('455'), 'monolit-zhbi77-seo-msk');
// #14722: сайт и «Регион» — разные проекты, ни один код не потерян и не добавлен.
for (const [name, codes] of [
  ['Монолит Регион | SEO | СПб', '255 258 263 261'], ['Монолит gbi78.ru | SEO | СПб', '126 129 130 128'],
  ['Монолит metall-prokat78.ru | SEO | СПб', '215 217 218 216'], ['Монолит monolit.spb.ru | SEO | СПб', '496 497'],
  ['Монолит | SEO | СПб', '546 547 541'],
  ['Монолит Регион | SEO | МСК', '260 264 254 592'], ['Монолит zhbi77.ru | SEO | МСК', '455 457 456'],
  ['Монолит Регион | SEO | КРД', '471 472 591 473'], ['Монолит gbi78.ru | SEO | КРД', '135 136 138 137'],
  ['Монолит Регион | SEO | Ростов-на-Дону', '603 7771 707'], ['Монолит gbi78.ru | SEO | Ростов-на-Дону', '611'],
  ['Монолит Регион | SEO | Волгоград', '606 7778 706'], ['Монолит gbi78.ru | SEO | Волгоград', '617'],
  ['Монолит Регион | SEO | Нижний Новгород', '597 705 7777'], ['Монолит gbi78.ru | SEO | Нижний Новгород', '608'],
  ['Монолит Регион | SEO | Воронеж', '7779 708 600'], ['Монолит gbi78.ru | SEO | Воронеж', '614'],
  ['Монолит metall-prokat78.ru | SEO ФИД | СПб', '167 975 985'], ['Монолит gbi78.ru | SEO ФИД | СПб', '168 974 984'],
  // #14919
  ['Монолит zhbi77.ru | SEO ФИД | МСК', '434 5971 5972'], ['Монолит gbi78.ru | SEO | МСК', '132 133 134'],
] as const) {
  const own = Object.keys(SOURCE_ATTRS).filter(code => project(code) === name);
  assert.deepEqual(own.sort(), codes.split(' ').sort(), name);
}
// Склеек «сайт + Регион» и «два сайта» больше нет ни в одном проекте.
const sites = new Map<string, Set<string>>();
for (const [code, name] of Object.entries(SOURCE_NAMES)) {
  const site = /^Регион\s+-/i.test(name) ? 'Регион' : /[a-zа-я0-9.-]+\.(ru|shop|рф|com|su)(?![a-zа-я])/i.exec(name)?.[0].toLowerCase();
  if (!site) continue;
  const pid = sourceProject(code);
  sites.set(pid, (sites.get(pid) ?? new Set()).add(site));
}
// У «Директа» разделения по сайтам нет (#14919, этап 2): сайты «Монолита» и АвтоСнабСтроя (СПб/МСК) — в общем проекте.
assert.deepEqual([...sites.get('monolit-direkt-spb')!].sort(), ['gbi78.ru', 'metall-prokat78.ru']);
sites.delete('monolit-direkt-spb');
for (const [pid, found] of sites) assert.equal(found.size, 1, `${projectName(pid)}: ${[...found].join(', ')}`);
// Прежний id из сохранённого отчёта отбирает те же коды, что и до разделения.
const picked = (value: string) => Object.keys(SOURCE_ATTRS).filter(sourceIdMatcher(attrIdSet('project', value, new Map()))).sort();
assert.deepEqual(picked('monolit-seo-msk'), ['254', '260', '264', '455', '456', '457', '592']);
assert.equal(picked('monolit-seo-spb').length, 17);
assert.equal(picked('monolit-seo-fid-spb').join(), '167,168,974,975,984,985');
assert.equal(expandProjects(['monolit-seo-spb']).length, 5);
for (const id of Object.values(MONOLIT_SPLITS).flat()) assert.equal(projectBrand(id), 'brand:monolit', id);
// #14919: фиды zhbi77 — отдельный проект канала «SEO ФИД», бренд «Монолит»; прежний «SEO МСК» их не берёт.
for (const code of ['434', '5971', '5972']) {
  assert.equal(sourceProject(code), 'monolit-zhbi77-seo-fid-msk', code);
  assert.equal(sourceAttr('channel', code), 'SEO ФИД', code);
  assert.ok(SOURCE_NAMES[code].includes('zhbi77.ru'), code);
  assert.ok(!picked('monolit-seo-msk').includes(code), code);
}
assert.equal(projectBrand('monolit-zhbi77-seo-fid-msk'), 'brand:monolit');
assert.equal(projectBrand('monolit-gbi78-seo-msk'), 'brand:monolit');
// Телефонов в названиях проектов нет.
for (const name of PROJECT_NAMES.values()) assert.doesNotMatch(name, /\d{7}/, name);
// #14919, этап 2 (Стас 25.12): YD, RSYA, Din, Dir — «Директ», ЯК — «Карты»; город из названия, иначе СПб.
const stage2 = Object.entries(SOURCE_NAMES).filter(([code]) => [
  ...'22 26 391 448 449 417 418 419 6153 420 421 423 424 435 436 433 131 38311 3833 367 182 195 198 351 450 5 6 27 28 35 36 232 234 352 363 364 368'.split(' '),
  ...'309 280 318 323 341 259 262 269 271 283 290 294 302 305 307 311 313 316 320 325 327 335 337 339'.split(' '),
].includes(code));
assert.equal(stage2.length, 61);
for (const [code, name] of stage2) {
  const channel = name.includes('(ЯК)') ? 'Карты' : 'Директ';
  const city = name.includes('МСК') ? 'МСК' : name.includes('(МО)') ? 'МО' : 'СПб';
  assert.equal(sourceAttr('channel', code), channel, code);
  assert.ok(project(code).endsWith(`| ${channel} | ${city}`), `${code}: ${project(code)}`);
  assert.notEqual(projectBrand(sourceProject(code)), undefined, code);
}
assert.equal(project('341'), 'НКЗ | Карты | СПб');
assert.equal(project('5'), 'Монолит | Директ | СПб');
assert.equal(project('259'), 'Монолит | Карты | СПб');
// «Уточнить канал / проект» и неизвестные сайты по названию не разносятся — решает Стас.
for (const code of ['172', '196', '346', '237', '634', '6361']) assert.ok(!Object.hasOwn(SOURCE_ATTRS, code), code);
// #14632: 647 ушёл из «САРАФАН», соседние числовые коды остались.
assert.equal(project('647'), 'ТД Монолит | SEO | МСК');
for (const code of ['643', '649', '6714', '781230983044', '9052039172']) assert.equal(sourceProject(code), 'sarafan', code);
for (const [pid, name] of [
  ['stroymarket-msk-seo-msk', 'СтройМаркет МСК | SEO | МСК'],
  ['torgovo-stroitelnaya-kompaniya-seo-krd', 'Торгово Строительная компания | SEO | КРД'],
  ['torgovo-stroitelnaya-kompaniya-direkt-spb', 'Торгово Строительная компания | Директ | СПб'],
  ['torgovo-stroitelnaya-kompaniya-seo-spb', 'Торгово Строительная компания | SEO | СПб'],
]) {
  assert.equal(PROJECT_NAMES.get(pid), name);
  assert.equal(PROJECT_NAMES.has(`${pid}-2`), false);
  // Отбор берёт источники обеих записей.
  const codes = Object.entries(SOURCE_ATTRS).filter(([, [p]]) => p === pid || p === `${pid}-2`);
  assert.ok(new Set(codes.map(([, [p]]) => p)).size === 2, name);
  const has = sourceIdMatcher(attrIdSet('project', pid, new Map()));
  for (const [code] of codes) assert.ok(has(code), `${name}: ${code}`);
}
assert.equal(sourceAttrs('toString'), null);

// Отбор (дрилл, группировки, фильтр): сделки без источника входят в САРАФАН и только в него.
const catalog = new Map([['999|NEW', { name: 'MAX Wappi: manager1' }], ['999999', { name: 'Новый сайт' }]]);
for (const [key, sarafan, other, unmapped] of [
  ['project', 'sarafan', 'monolit-region-seo-spb', 'unmapped'],
  ['channel', 'САРАФАН', 'SEO', UNMAPPED_LABEL],
  ['kind', 'Единый источник САРАФАН', 'Телефон / звонок', UNMAPPED_LABEL],
] as const) {
  const rids = ['__null__', 'CALL', '999|NEW', '255', '999999', 'zzz'];
  assert.deepEqual(rids.map(sourceIdMatcher(attrIdSet(key, sarafan, catalog))), [true, true, true, false, false, false], key);
  assert.deepEqual(rids.map(sourceIdMatcher(attrIdSet(key, other, catalog))), [false, false, false, true, false, false], key);
  assert.deepEqual(rids.map(sourceIdMatcher(attrIdSet(key, unmapped, catalog))), [false, false, false, false, true, true], key);
  assert.match(sourceIdsWhere(attrIdSet(key, sarafan, catalog)), /^\(d\.source_id IS NULL OR d\.source_id IN \(/);
  assert.match(sourceIdsWhere(attrIdSet(key, other, catalog)), /^d\.source_id IN \(/);
  assert.match(sourceIdsWhere(attrIdSet(key, unmapped, catalog)), /^\(d\.source_id IS NOT NULL AND d\.source_id NOT IN \(/);
}
assert.equal(sourceIdsWhere({ orNull: [] }), 'd.source_id IS NULL');
// Прежнее условие «Не распределено» группировок не изменилось.
assert.equal(sourceIdsWhere({ exclude: ['255'] }), "(d.source_id IS NOT NULL AND d.source_id NOT IN ('255'))");
assert.equal(sourceIdMatcher({ exclude: ['255'] })('__null__'), false);

// 14087: строка «значение × проект/тип/вид».
assert.equal(sourceAttr('channel', '255'), 'SEO');
assert.equal(sourceAttr('kind', '255'), 'Телефон / звонок');
const rowId = attrRowId('Бренд @@ x', 'channel', 'SEO ФИД');
assert.deepEqual(splitAttrRowId(rowId), { value: 'Бренд @@ x', attr: { key: 'channel', value: 'SEO ФИД' } });
assert.deepEqual(splitAttrRowId('14|44A3B277'), { value: '14|44A3B277', attr: null });
assert.equal(isAttrGrouping('team'), false);
assert.equal(isAttrGrouping('src_kind'), true);

// Клик по цифре секции: id секции отбирает только по источникам, при любом разрезе (без «1=0»).
const sectionId = attrRowId(ATTR_ANY, 'channel', 'SEO');
assert.deepEqual(splitAttrRowId(sectionId), { value: ATTR_ANY, attr: { key: 'channel', value: 'SEO' } });
// Справочник источников и пулы БД заменены заглушками: запросы идут только за справочником.
const stub = { query: async () => ({ rows: [] }) };
Object.assign(globalThis, { __analsteroidSaPool: stub, __analsteroidYcPool: new Map([['sys', stub]]) });
process.env.YC_SYSTEM_DB = 'sys';
process.env.YC_ANALYTICS_DB = 'sys';
for (const dim of ['project', 'branch', 'department', 'product_group', 'brand'] as const) {
  const where = await dimensionWhere(dim, sectionId);
  assert.match(where, /^d\.source_id IN \(/, dim);
  assert.ok(where.includes("'255'"), dim);
}
// Строка внутри секции по-прежнему отбирает по обоим.
assert.match(await dimensionWhere('product_group', attrRowId('Песок', 'channel', 'SEO')), /^\(d\.head_group_name = 'Песок'\) AND \(d\.source_id IN/);

console.log('report-projects: ok');

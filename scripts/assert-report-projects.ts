// Разрез «Проект» (задача 14085): правила соответствия и условия отбора сделок.
import assert from 'node:assert/strict';
import { sourceAttrs, sourceProject, sourceAttr, projectName, attrRowId, splitAttrRowId, isAttrGrouping, UNMAPPED_LABEL } from '../lib/marketing/sourceAttrs';
import { SOURCE_ATTRS, PROJECTS } from '../lib/marketing/sourceAttrsData';
import { sourceIdsWhere, sourceIdMatcher } from '../lib/marketing/sources';
import { MARKETING_PRESETS } from '../lib/marketing/presets';

assert.equal(Object.keys(MARKETING_PRESETS)[0], 'projects', 'отчёт первый в «Маркетинге»');

const project = (id: string | null, name?: string) => projectName(sourceProject(id, name));
assert.equal(sourceProject('255'), 'monolit-seo-spb', 'в URL и сохранённых отчётах — id, не номер строки');
assert.equal(project('255'), 'Монолит | SEO | СПб');
assert.equal(project('JIVO AI'), 'JIVO A', 'JIVO A отдельно от САРАФАН');
for (const code of ['CALL', 'RECOMMENDATION', '6714', '']) assert.equal(sourceProject(code), 'sarafan', code);
assert.equal(sourceProject('999|NEW', 'MAX Wappi: manager1'), 'sarafan', 'новый Wappi');
assert.equal(project('999999', 'Номер свободный'), 'Свободный - не занятый источник');
assert.equal(project('999999', 'Новый сайт'), UNMAPPED_LABEL);
assert.equal(sourceProject(null), 'unmapped');
// Все коды соответствия ведут в существующий проект.
for (const [code, [pid]] of Object.entries(SOURCE_ATTRS)) assert.ok(Object.hasOwn(PROJECTS, pid), code);
assert.equal(sourceAttrs('toString'), null);

// «Не разнесено» забирает и сделки без источника, и неизвестные коды.
const rest = { exclude: ['255'], withNull: true };
assert.equal(sourceIdsWhere(rest), "(d.source_id IS NULL OR d.source_id NOT IN ('255'))");
assert.deepEqual(['__null__', 'zzz', '255'].map(sourceIdMatcher(rest)), [true, true, false]);
// Прежнее условие «Не распределено» группировок не изменилось.
assert.equal(sourceIdsWhere({ exclude: ['255'] }), "(d.source_id IS NOT NULL AND d.source_id NOT IN ('255'))");
assert.equal(sourceIdMatcher({ exclude: ['255'] })('__null__'), false);

// 14087: строка «значение × проект/тип/вид».
assert.equal(sourceAttr('channel', '255'), 'SEO');
assert.equal(sourceAttr('kind', '255'), 'Телефон / звонок');
assert.equal(sourceAttr('channel', null), UNMAPPED_LABEL);
const rowId = attrRowId('Бренд @@ x', 'channel', 'SEO ФИД');
assert.deepEqual(splitAttrRowId(rowId), { value: 'Бренд @@ x', attr: { key: 'channel', value: 'SEO ФИД' } });
assert.deepEqual(splitAttrRowId('14|44A3B277'), { value: '14|44A3B277', attr: null });
assert.equal(isAttrGrouping('team'), false);
assert.equal(isAttrGrouping('src_kind'), true);

console.log('report-projects: ok');

// Разрез «Проект» (задача 14085): правила соответствия и условия отбора сделок.
import assert from 'node:assert/strict';
import { sourceAttrs, sourceProject, UNMAPPED_LABEL } from '../lib/marketing/sourceAttrs';
import { sourceIdsWhere, sourceIdMatcher } from '../lib/marketing/sources';
import { MARKETING_PRESETS } from '../lib/marketing/presets';

assert.equal(Object.keys(MARKETING_PRESETS)[0], 'projects', 'отчёт первый в «Маркетинге»');

assert.equal(sourceProject('255'), 'Монолит | SEO | СПб');
assert.equal(sourceProject('JIVO AI'), 'JIVO A', 'JIVO A отдельно от САРАФАН');
for (const code of ['CALL', 'RECOMMENDATION', '6714', '']) assert.equal(sourceProject(code), 'САРАФАН', code);
assert.equal(sourceProject('999|NEW', 'MAX Wappi: manager1'), 'САРАФАН', 'новый Wappi');
assert.equal(sourceProject('999999', 'Номер свободный'), 'Свободный - не занятый источник');
assert.equal(sourceProject('999999', 'Новый сайт'), UNMAPPED_LABEL);
assert.equal(sourceProject(null), UNMAPPED_LABEL);
assert.equal(sourceAttrs('toString'), null);

// «Не разнесено» забирает и сделки без источника, и неизвестные коды.
const rest = { exclude: ['255'], withNull: true };
assert.equal(sourceIdsWhere(rest), "(d.source_id IS NULL OR d.source_id NOT IN ('255'))");
assert.deepEqual(['__null__', 'zzz', '255'].map(sourceIdMatcher(rest)), [true, true, false]);
// Прежнее условие «Не распределено» группировок не изменилось.
assert.equal(sourceIdsWhere({ exclude: ['255'] }), "(d.source_id IS NOT NULL AND d.source_id NOT IN ('255'))");
assert.equal(sourceIdMatcher({ exclude: ['255'] })('__null__'), false);

console.log('report-projects: ok');

// node --experimental-strip-types scripts/assert-report-query-metrics.ts — набор метрик запроса (#14617).
import assert from 'node:assert/strict';
import { queryMetricIds } from '../lib/reports/queryMetricIds.ts';

const base = { fetched: ['a', 'b'], shown: ['a', 'b'], sortBy: null, filtered: [] as string[], coreIds: new Set(['core']) };
const q = (o: Partial<typeof base> | { sortBy: string }) => queryMetricIds({ ...base, ...o });

assert.deepEqual(q({}), ['a', 'b']);
// Убрали A, добавили C, вернули A — набор на каждом шаге содержит всё показанное.
assert.deepEqual(q({ fetched: ['a', 'b', 'c'], shown: ['b', 'c'] }), ['a', 'b', 'c']);
assert.deepEqual(q({ fetched: ['a', 'b', 'c'], shown: ['b', 'c', 'a'] }), ['a', 'b', 'c']);
// Скрытая колонка с фильтром или сортировкой запрашивается.
assert.deepEqual(q({ fetched: ['b'], shown: ['b'], filtered: ['a'] }), ['a', 'b']);
assert.deepEqual(q({ fetched: ['b'], shown: ['b'], sortBy: 'z::deltaPct' }), ['b', 'z']);
assert.deepEqual(q({ sortBy: 'a::delta' }), ['a', 'b']); // показанная — без нового запроса
assert.deepEqual(q({ sortBy: '__responsible__' }), ['a', 'b']);
// «Все основные».
assert.deepEqual(q({ fetched: ['all_core'], shown: ['all_core'], sortBy: 'x' }), ['all_core']);
assert.deepEqual(q({ fetched: ['all_core'], shown: ['core'] }), ['all_core']); // удаление не перезапрашивает
assert.deepEqual(q({ fetched: ['all_core', 'core', 'c'], shown: ['core', 'c'] }), ['all_core', 'c']);
console.log('assert-report-query-metrics: OK');

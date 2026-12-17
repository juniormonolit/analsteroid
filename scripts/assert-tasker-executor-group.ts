// Вкладки Задачника «Менеджеры / РОПы / Логистика» (собрание 17.12): на ком задача. npm run test:tasker (без БД).
import assert from 'node:assert/strict';
import { defaultGroup, groupPersonId, isOpenForCount, taskGroup, type GroupSets } from '../features/tasker/executorGroup';

const sets: GroupSets = { logistics: new Set(['900', '901']), rops: new Set(['50', '60']) };
const g = (kind: string | null, managerId: string, executorId: string | null = null) => taskGroup({ kind, managerId, executorId }, sets);

// «Практика»: исполнитель РОП — задача всё равно про менеджера
assert.equal(g('practice', '100', '50'), 'managers');
// «Теория»: исполнитель тренер — про менеджера
assert.equal(g('theory', '100', '777'), 'managers');
// Показатель самого РОПа / директора — «РОПы»
assert.equal(g('practice', '50', '60'), 'rops');
// Задача по сделке на менеджера (исполнитель — он же)
assert.equal(g('deal', '100', '100'), 'managers');
// Задача по сделке на логиста (форма «Задача руководителю логистики») — «Логистика», чей бы ни был менеджер сделки
assert.equal(g('deal', '100', '900'), 'logistics');
// Будущий вид задачи на исполнителя: исполнитель-РОП — «РОПы»
assert.equal(g('deal_logist', '100', '50'), 'rops');
// Нет исполнителя — по менеджеру
assert.equal(g('deal', '901', null), 'logistics');
assert.equal(g(null, '100'), 'managers');
// «Задача РОПу» (331) — всегда «РОПы», даже если РОП не попал в набор
assert.equal(g('rop', '777', '777'), 'rops');
// «Задача по товару» (17.12) на логиста — «Логистика», на директора по продажам — «РОПы»
assert.equal(g('rop', '900', '900'), 'logistics');
assert.equal(g('rop', '2098', '2098'), 'rops');

// Фильтр «исполнитель во вкладке» (17.12): по кому задача во вкладке
const who = (kind: string | null, managerId: string, executorId: string | null, group: 'managers' | 'rops' | 'logistics') => groupPersonId({ kind, managerId, executorId }, group);
assert.equal(who('deal', '100', '900', 'logistics'), '900', 'Логистика — исполнитель-логист, не менеджер сделки');
assert.equal(who('deal', '901', null, 'logistics'), '901', 'нет исполнителя — менеджер');
assert.equal(who('rop', '50', '50', 'rops'), '50', 'Задача РОПу — сам РОП');
assert.equal(who('rop', '900', '900', 'logistics'), '900', 'Задача по товару на логиста — логист');
assert.equal(who('practice', '50', '60', 'rops'), '50', 'показатель РОПа — РОП, не исполнитель-директор');
assert.equal(who('deal_logist', '100', '50', 'rops'), '50', 'задача на исполнителя-РОПа — исполнитель');
assert.equal(who('practice', '100', '50', 'managers'), '100', 'Менеджеры — менеджер');
assert.equal(who('deal', '100', '100', 'managers'), '100');

// Вкладка по умолчанию
assert.equal(defaultGroup([]), 'managers');
assert.equal(defaultGroup(['logistics', 'logistics']), 'logistics', 'всё в одной — она');
assert.equal(defaultGroup(['logistics', 'managers']), 'managers');
assert.equal(defaultGroup([undefined, 'managers']), 'managers');
assert.equal(defaultGroup(['rops', null]), 'managers', 'без вкладки = «Менеджеры»');

// Счётчик — открытые
assert.equal(isOpenForCount('new'), true);
assert.equal(isOpenForCount('review'), true);
assert.equal(isOpenForCount('done'), false);
assert.equal(isOpenForCount('result'), false);

console.log('assert-tasker-executor-group: OK');

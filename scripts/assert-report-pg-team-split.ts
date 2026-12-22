// Тест раскладки «Товарные группы» по отделам (баг 22.12: группировка «По отделу / По филиалу»
// схлопывалась в одну строку «Без отдела» / «Санкт-Петербург»). Запуск: npm run test:report-pg-team-split
import assert from 'node:assert/strict';
import { splitProductGroupRowsByTeam } from '../features/reports/engine/productGroupTeamSplit.ts';

const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const info = new Map([
  ['10', { branch: 'Москва', department: 'МСК ОС', departmentId: A }],
  ['11', { branch: 'Москва', department: 'МСК ОС', departmentId: A }],
  ['12', { branch: 'Краснодар', department: 'КРД', departmentId: B }],
  ['13', { branch: 'СПб', department: null, departmentId: null }], // в оргструктуре, но без отдела
]);
const rows = [
  { dimension_id: '7|10', funnel_id: 0, deals: 3 },
  { dimension_id: '7|11', funnel_id: 0, deals: 2 },
  { dimension_id: '7|11', funnel_id: 1, deals: 1 },
  { dimension_id: '7|12', funnel_id: 0, deals: 5 },
  { dimension_id: '7|99', funnel_id: 0, deals: 4 },          // уволен — нет в активной оргструктуре
  { dimension_id: '__none__|__null__', funnel_id: 0, deals: 1 },
  { dimension_id: 'Кровля | фасад|13', funnel_id: 0, deals: 6 }, // by_max: «|» в имени группы
];
const work = new Map([['7|10', { primary: 1, repeat: 0, all: 1 }], ['7|11', { primary: 0, repeat: 2, all: 2 }], ['7|12', { primary: 1, repeat: 1, all: 2 }]]);

const r = splitProductGroupRowsByTeam(rows, work, info);
assert.deepEqual(r.rows.map(x => x.dimension_id), [
  `7@@${A}`, `7@@${A}`, `7@@${A}`, `7@@${B}`, '7@@__no_team__', '__none__@@__no_team__', 'Кровля | фасад@@__no_team__',
]);
// funnel_id и метрики не тронуты — пилюли воронок применяются после раскладки.
assert.deepEqual(r.rows.map(x => [x.funnel_id, x.deals]), rows.map(x => [x.funnel_id, x.deals]));
assert.deepEqual(r.teamById.get(`7@@${A}`), { id: A, name: 'МСК ОС', branch: 'Москва' });
assert.deepEqual(r.teamById.get(`7@@${B}`), { id: B, name: 'КРД', branch: 'Краснодар' });
assert.deepEqual(r.teamById.get('7@@__no_team__'), { id: '__no_team__', name: 'Без отдела', branch: null });
assert.deepEqual(r.teamById.get('Кровля | фасад@@__no_team__'), { id: '__no_team__', name: 'Без отдела', branch: 'СПб' });
// Инвариант: сумма строк «группа × отдел» = строке группы без разбивки (ничего не потеряно и не задвоено).
const sumBy = (xs: { dimension_id: string; deals: number }[], key: (id: string) => string) => {
  const m = new Map<string, number>();
  for (const x of xs) m.set(key(x.dimension_id), (m.get(key(x.dimension_id)) ?? 0) + x.deals);
  return m;
};
assert.deepEqual(sumBy(r.rows, id => id.slice(0, id.lastIndexOf('@@'))), sumBy(rows, id => id.slice(0, id.lastIndexOf('|'))));
// «Сделок в работе» — по тем же id, менеджеры одного отдела сложены.
assert.deepEqual(r.work.get(`7@@${A}`), { primary: 1, repeat: 2, all: 3 });
assert.deepEqual(r.work.get(`7@@${B}`), { primary: 1, repeat: 1, all: 2 });
console.log('report pg team split: ok');

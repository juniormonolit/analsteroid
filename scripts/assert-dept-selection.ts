// Фильтр «Отделы» с выбором менеджеров (задача 19.12): логика дерева выбора, совместимость со
// старым форматом (только отделы), подпись кнопки и SQL-условие сервера.
// Запуск: npm run test:dept-selection
import assert from 'node:assert/strict';
import {
  allSelectionIds, normalizeSelection, expandSelection, compressSelection, deptSelectionLabel,
  splitDeptSelection, orhInSelectionSql, managerToken, isManagerToken, type DeptSelectionNode,
} from '../lib/org/deptSelection.ts';
import { assignCities, assignCitiesSafe, groupByCity, type CityTreeNode } from '../lib/org/deptCities.ts';

let passed = 0;
const ok = (cond: boolean, label: string) => { assert.ok(cond, label); passed++; };
const sorted = (xs: Iterable<string>) => [...xs].sort();

// Департамент НЦ (10) → Команда Матвеевой (11: менеджеры 101, 102, 103), Команда Новикова (12: 201, 202),
// Отдел ЖБИ (13: без менеджеров в списке). Отдельно — Отдел ОС (20: 301).
const tree: DeptSelectionNode[] = [
  { bitrixId: '10', children: [
    { bitrixId: '11', managers: [{ id: '101' }, { id: '102' }, { id: '103' }] },
    { bitrixId: '12', managers: [{ id: '201' }, { id: '202' }] },
    { bitrixId: '13' },
  ] },
  { bitrixId: '20', managers: [{ id: '301' }] },
];

// Токены.
ok(managerToken(101) === 'm_101' && isManagerToken('m_101') && !isManagerToken('101') && !isManagerToken('m_x'), 'токен менеджера');
ok(/^[\w-]{1,64}$/.test(managerToken('123456')), 'токен проходит валидацию /api/me/departments');
assert.deepEqual(splitDeptSelection(['11', 'm_201', '13']), { deptIds: ['11', '13'], managerIds: ['201'] }); passed++;

// Старая ссылка/настройка — только отделы — проходит туда и обратно без изменений.
const old = ['10', '11', '12', '13'];
ok(sorted(compressSelection(tree, expandSelection(tree, old))).join() === sorted(old).join(), 'старый выбор (только отделы) не меняется');
const oldPart = ['11', '13'];
ok(sorted(compressSelection(tree, expandSelection(tree, oldPart))).join() === sorted(oldPart).join(), 'старый частичный выбор не меняется');
ok(compressSelection(tree, expandSelection(tree, [])).length === 0, 'пусто = все отделы');

// Отдел целиком раскрывается до менеджеров (для галочек), наружу уходит без токенов.
const exp = expandSelection(tree, ['11']);
ok(['11', 'm_101', 'm_102', 'm_103'].every(id => exp.has(id)), 'отдел раскрыт до менеджеров');
assert.deepEqual(compressSelection(tree, exp), ['11']); passed++;

// Сняли одного менеджера — отдел «частично»: id отдела уходит, остаются токены.
const partial = new Set(exp); partial.delete('m_102');
const partialNorm = normalizeSelection(tree, partial);
ok(!partialNorm.has('11'), 'отдел без одного менеджера — не выбран целиком');
assert.deepEqual(sorted(compressSelection(tree, partial)), ['m_101', 'm_103']); passed++;
ok(deptSelectionLabel(compressSelection(tree, partial)) === '2 мен.', 'подпись только менеджеров');

// Выбрали всех менеджеров поштучно — отдел становится выбранным целиком.
const allByHand = new Set(['m_201', 'm_202']);
assert.deepEqual(compressSelection(tree, allByHand), ['12']); passed++;

// Департамент целиком = все подотделы и все менеджеры; снятие одного менеджера снимает и департамент.
const dep = expandSelection(tree, ['10', '11', '12', '13']);
ok(allSelectionIds(tree[0]).every(id => dep.has(id)), 'департамент раскрыт целиком');
dep.delete('m_201');
const depOut = sorted(compressSelection(tree, dep));
assert.deepEqual(depOut, ['11', '13', 'm_202']); passed++;
ok(deptSelectionLabel(depOut) === '2 отд. · 1 мен.', 'подпись «2 отд. · 1 мен.»');

// Подписи.
ok(deptSelectionLabel([]) === 'Все отделы', 'подпись: всё');
ok(deptSelectionLabel(['11', '12', '13']) === '3 отд.', 'подпись: только отделы — как раньше');

// SQL: отдел из списка ИЛИ менеджер поштучно, тот же параметр; без алиаса и с ним.
const sql = orhInSelectionSql('orh', '$1');
ok(sql.includes('orh.department_id IN (SELECT id FROM sa.departments WHERE bitrix_department_id::text = ANY($1))'), 'SQL: ветка отделов');
ok(sql.includes("('m_' || orh.manager_bitrix_user_id::text) = ANY($1)"), 'SQL: ветка менеджеров');
ok(orhInSelectionSql(null, '$3::text[]').startsWith('(department_id IN') && orhInSelectionSql(null, '$3::text[]').includes('ANY($3::text[])'), 'SQL: без алиаса, типизированный параметр');

// ── Город — первый уровень показа (задача #14083) ────────────────────────────
type Node = DeptSelectionNode & CityTreeNode & { children?: Node[] };
const unit = (bitrixId: string, managerIds: string[] = [], children: Node[] = []): Node =>
  ({ id: `u${bitrixId}`, bitrixId, managers: managerIds.map(id => ({ id })), children });
// Шесть подразделений под «Отделом продаж», как в оргструктуре, плюс пустое.
const org: Node[] = [
  unit('20', ['1'], [unit('28', ['2', '3'])]),      // Департамент НЦ
  unit('21', ['4'], [unit('63', ['5'])]),           // Департамент ОС
  unit('23', ['6'], [unit('33', ['7'])]),           // Департамент ЮЛ
  unit('24', ['8'], [unit('35', ['9', '10'], [unit('611')]), unit('36')]), // Московский филиал
  unit('22', [], [unit('31', ['11'])]),             // Отдел стажировки
  unit('25', ['12'], [unit('414', ['13'])]),        // Филиал Краснодар
  unit('99'),                                       // без людей
];
const counts = (ids: string[], branch: string, count = 1) => ids.map(id => ({ departmentId: `u${id}`, branch, count }));
assignCities(org, [
  ...counts(['20', '28', '21', '63', '23', '33', '31'], 'СПб'),
  ...counts(['24', '35'], 'Москва/МО', 5),
  ...counts(['25', '414'], 'Краснодар'),
  ...counts(['35'], 'СПб'), // одиночка с чужим филиалом не переносит подразделение
]);
const grouped = groupByCity(org);
assert.deepEqual(grouped.cities.map(c => c.name), ['Санкт-Петербург', 'Москва', 'Краснодар']); passed++;
assert.deepEqual(grouped.cities.map(c => c.nodes.map(n => n.bitrixId)), [['20', '21', '23', '22'], ['24'], ['25']]); passed++;
assert.deepEqual(grouped.rest.map(n => n.bitrixId), ['99']); passed++;
ok(org[3].children![0].children![0].city === 'Москва', 'город на всём поддереве, включая пустые отделы');

// Галочка города (все id его узлов разом) = ручной выбор всех его отделов по одному.
for (const city of grouped.cities) {
  const byCity = normalizeSelection(org, new Set(city.nodes.flatMap(allSelectionIds)));
  let byHand = new Set<string>();
  for (const n of city.nodes) byHand = normalizeSelection(org, new Set([...byHand, ...allSelectionIds(n)]));
  assert.deepEqual(sorted(compressSelection(org, byCity)), sorted(compressSelection(org, byHand))); passed++;
  assert.deepEqual(sorted([...byCity].filter(isManagerToken)), sorted([...byHand].filter(isManagerToken))); passed++;
}
const spb = grouped.cities[0].nodes.flatMap(allSelectionIds);
assert.deepEqual(sorted(compressSelection(org, new Set(spb))), sorted(['20', '28', '21', '63', '23', '33', '22', '31'])); passed++;

// Сохранённый выбор и ссылки: тот же набор, что без городов; id города в него не попадает.
for (const saved of [['20', '28'], ['25', '414', 'm_5'], ['m_9', 'm_10'], ['611']]) {
  const out = compressSelection(org, expandSelection(org, saved));
  ok(out.every(id => /^(m_)?\d+$/.test(id)), 'в выборе только отделы и менеджеры');
  assert.deepEqual(sorted(expandSelection(org, out)), sorted(expandSelection(org, saved))); passed++;
}
assert.deepEqual(sorted(compressSelection(org, expandSelection(org, ['25', '414', 'm_5']))), ['25', '414', '63']); passed++;

// Частичный выбор города: часть id выбрана, не все.
const part = expandSelection(org, ['20', '28']);
ok(spb.some(id => part.has(id)) && !spb.every(id => part.has(id)), 'город выбран частично');

// Срез прав: вложенный отдел верхней строкой остаётся в своём городе; пустое дерево — пусто.
assert.deepEqual(groupByCity([org[3].children![0]]).cities.map(c => c.name), ['Москва']); passed++;
assert.deepEqual(groupByCity([]), { cities: [], rest: [] }); passed++;

// Поровну людей в двух филиалах — город один и тот же при любом порядке строк.
const tie = [...counts(['1'], 'Краснодар', 3), ...counts(['1'], 'Москва/МО', 3), ...counts(['1'], 'Екатеринбург', 3)];
for (const rows of [tie, [...tie].reverse()]) {
  const node = unit('1');
  assignCities([node], rows);
  assert.equal(node.city, 'Москва'); passed++;
}

// Сбой запроса филиалов: не бросает, дерево целиком без городов, ошибка в логе.
const broken = [unit('20', ['1']), unit('25', ['2'])];
const logged: unknown[][] = [];
const realError = console.error;
console.error = (...args: unknown[]) => { logged.push(args); };
try {
  await assignCitiesSafe(broken, () => Promise.reject(new Error('permission denied for table org_resolved_hierarchy')));
} finally {
  console.error = realError;
}
assert.deepEqual(groupByCity(broken), { cities: [], rest: broken }); passed++;
ok(logged.length === 1 && String(logged[0][1]).includes('permission denied'), 'ошибка записана в лог');

console.log(`OK dept selection: ${passed} проверок`);

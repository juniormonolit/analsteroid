// Фильтр «Отделы» с выбором менеджеров (задача 19.12): логика дерева выбора, совместимость со
// старым форматом (только отделы), подпись кнопки и SQL-условие сервера.
// Запуск: npm run test:dept-selection
import assert from 'node:assert/strict';
import {
  allSelectionIds, normalizeSelection, expandSelection, compressSelection, deptSelectionLabel,
  splitDeptSelection, orhInSelectionSql, managerToken, isManagerToken, type DeptSelectionNode,
} from '../lib/org/deptSelection.ts';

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

console.log(`OK dept selection: ${passed} проверок`);

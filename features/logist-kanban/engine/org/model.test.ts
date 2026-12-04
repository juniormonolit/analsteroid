/**
 * Тест оргструктуры логистики (чистые функции, без БД и Битрикса): посев из отделов/проектов, наложение ручных правок
 * (ручное главнее), логистическая часть видимости и canSeeTask. Фикстура повторяет форму реального дерева 04.12
 * (Отдел снабжения → департаменты ЛОГ → отделы-«проекты» с начальниками-логистами), id выдуманы.
 *
 * Запуск: node --experimental-strip-types --import ./scripts/ts-resolve-register.mjs features/logist-kanban/engine/org/model.test.ts
 */
import {
  effectiveOrg, findSupplyRoots, manualStatus, orgScopeFor, positionIsLogist, seedFromBitrix, linkKey, linkedPeople,
  type OrgLink, type SeedDept, type SeedUser,
} from './model';
import { canSeeTask, type LogistScope } from './scope';

let failures = 0, passed = 0;
function check(cond: boolean, label: string) {
  if (cond) passed++;
  else { failures++; console.error('FAIL:', label); }
}
const eqSet = <T,>(a: Set<T>, b: T[]) => a.size === b.length && b.every(x => a.has(x));

// ── фикстура ─────────────────────────────────────────────────────────────────────────────
const D = (id: string, name: string, parent: string | null, head: string | null = null): SeedDept => ({ id, name, parent, head });
const departments: SeedDept[] = [
  D('1', 'Дирекция', null),
  D('3', 'Отдел продаж', '1'),
  D('30', 'Московский филиал', '3', '900'),
  D('15', 'Отдел снабжения', '1', '100'),           // корень, начальник — «видит всё»
  D('39', 'Департамент ЛОГ ОС', '15', '200'),       // руководитель логистов
  D('48', 'Кровля, профлист', '39', '210'),          // отдел = проект 10, начальник — логист и руководитель
  D('637', 'Расчетный отдел', '48', '211'),          // вложенный: начальник 211 подчинён 210
  D('49', 'Газобетон', '39', '220'),                 // проект 7
  D('51', 'Курьеры ОС', '39'),                       // без начальника, без проекта — курьеры
  D('42', 'ЛОГ Московский филиал ОС', '15', '300'),
  D('654', 'мск_Кирпич', '42', '310'),               // проект 113
  D('416', 'мск_Стеновые', '42'),                    // нет проекта с таким названием, без начальника
];
const U = (id: string, position: string | null, deptIds: string[], active = true): SeedUser => ({ id, name: `Сотрудник ${id}`, position, active, deptIds });
const usersArr: SeedUser[] = [
  U('100', 'CEO', ['15']),
  U('200', 'Руководитель отдела снабжения ОС', ['39']),
  U('210', null, ['48']),
  U('211', 'Расчётчик кровли', ['637']),
  U('212', 'Логист', ['48']),
  U('220', null, ['49']),
  U('230', 'Курьер', ['51']),
  U('300', null, ['42']),
  U('310', 'Логист ОС', ['654']),
  U('320', 'Помощник логиста', ['416']),
  U('900', 'COO', ['30']),                           // продажи, участник проектов — не логист
  U('901', 'Логист НЦ Роп ЖБИ', ['30']),             // продажи, но должность логистская — логист проекта
  U('999', 'Логист', ['48'], false),                 // уволен
];
const users = new Map(usersArr.map(u => [u.id, u]));
const projects = [
  { groupId: 10, name: 'Кровля, профлист' },
  { groupId: 7, name: 'Газобетон' },
  { groupId: 113, name: 'мск_Кирпич' },
  { groupId: 97, name: 'мск_Бетон' },
];
const projectMembers = new Map<number, string[]>([
  [10, ['100', '210', '212', '900', '999']],
  [7, ['220', '900']],
  [113, ['310']],
  [97, ['901', '320']],
]);

// ── findSupplyRoots / positionIsLogist ────────────────────────────────────────────────────
check(JSON.stringify(findSupplyRoots(departments)) === '["15"]', 'корень — «Отдел снабжения», вложенные ЛОГ-отделы не корни');
check(positionIsLogist('Помощница (Логист по утеплителю)', ['логист', 'снабж']), 'должность: логист в середине');
check(positionIsLogist('Снабженец ОС', ['логист', 'снабж']), 'должность: снабж');
check(!positionIsLogist('COO', ['логист', 'снабж']) && !positionIsLogist(null, ['логист']), 'должность: COO / пусто — не логист');

// ── посев ────────────────────────────────────────────────────────────────────────────────
const seed = seedFromBitrix({ departments, users, projects, projectMembers, positionPatterns: ['логист', 'снабж'] });
const has = (kind: string, s: string, o: string) => seed.links.some(l => l.kind === kind && l.subject === s && l.object === o);

check(has('role', '100', 'head'), 'начальник корня → head');
check(!seed.links.some(l => l.subject === '100' && l.kind === 'project'), 'head не получает проекты (видит всё и так)');
check(has('role', '200', 'lead') && has('logist', '200', '210') && has('logist', '200', '220'), 'руководитель департамента → начальники отделов в подчинённых');
check(has('logist', '200', '230'), 'курьеры отдела без начальника поднимаются к руководителю департамента');
check(has('logist', '210', '212') && has('logist', '210', '211') && has('role', '210', 'lead'), 'начальник отдела-проекта — руководитель своих + вложенного отдела');
check(has('logist', '300', '320'), 'отдел без начальника (мск_Стеновые) → сотрудники к руководителю филиала');
check(has('project', '210', '10') && has('project', '212', '10'), 'отдел «Кровля, профлист» = проект 10 → его люди');
check(!has('project', '211', '10'), 'вложенный отдел без своего проекта не наследует проект родителя (видно через руководителя)');
check(has('project', '310', '113'), 'участник/отдел мск_Кирпич → проект 113');
check(has('project', '901', '97') && has('role', '901', 'logist'), 'продажник с логистской должностью, участник проекта → логист проекта');
check(!seed.links.some(l => l.subject === '900' && (l.kind === 'project' || l.kind === 'role')), 'COO-участник проектов не логист');
check(seed.diagnostics.membersNotLogist.some(m => m.bitrixId === '900' && m.projects.length === 2), 'COO — в расхождениях «участник, но не логист»');
check(!seed.links.some(l => l.subject === '999' || l.object === '999'), 'уволенный не попадает никуда');
check(has('project', '320', '97') && has('role', '320', 'logist'), 'сотрудник снабжения — участник проекта → проект и роль');
check(!seed.links.some(l => l.subject === '230' && l.kind === 'role'), 'курьер без проекта и без логистской должности — без роли');
check(seed.diagnostics.supplyPeopleWithoutRole.includes('230'), 'курьер — в расхождениях «в отделе снабжения без роли»');
check(seed.diagnostics.deptsWithoutProject.includes('Курьеры ОС'), 'отделы без проекта — в расхождениях');
check(seed.diagnostics.projectsWithoutLogist.length === 0, 'у всех проектов фикстуры есть логист');
check(seed.links.every(l => l.source === 'bitrix' && l.effect === 'grant'), 'посев — только bitrix/grant');
check(new Set(seed.links.map(linkKey)).size === seed.links.length, 'посев без дублей');
check(seed.people.some(p => p.bitrixId === '900' && !p.inSupplyDept) && seed.people.some(p => p.bitrixId === '230' && p.inSupplyDept), 'справочник: и не-логисты проектов, и курьеры (для ручного включения)');

// начальник филиала, числящийся сотрудником дочернего отдела, не становится подчинённым начальника этого отдела
{
  const u2 = new Map(users); u2.set('300', U('300', null, ['42', '654']));
  const s2 = seedFromBitrix({ departments, users: u2, projects, projectMembers, positionPatterns: ['логист'] });
  const o2 = effectiveOrg(s2.links);
  check(!s2.links.some(l => l.kind === 'logist' && l.subject === '310' && l.object === '300'), 'начальник предка не подчинён начальнику дочернего отдела');
  check(orgScopeFor(o2, '300').logistIds.has('310') && !orgScopeFor(o2, '310').logistIds.has('300'), 'подчинение без колец');
}

// ── видимость по посеву ──────────────────────────────────────────────────────────────────
const org0 = effectiveOrg(seed.links);
const s212 = orgScopeFor(org0, '212');
check(s212.isLogist && !s212.isLogistLead && eqSet(s212.groupIds, [10]) && eqSet(s212.logistIds, ['212']), 'логист: свой проект, только сам');
const s210 = orgScopeFor(org0, '210');
check(s210.isLogistLead && eqSet(s210.logistIds, ['210', '211', '212']), 'начальник отдела: сам + подчинённые');
const s200 = orgScopeFor(org0, '200');
check(s200.isLogistLead && !s200.all, 'руководитель департамента — lead, не all');
check(s200.logistIds.has('211') && s200.logistIds.has('212'), 'руководитель видит подчинённых транзитивно');
check(eqSet(s200.groupIds, [10, 7]), 'руководитель видит проекты подчинённых (10, 7)');
check(orgScopeFor(org0, '100').all, 'head → all');
const s900 = orgScopeFor(org0, '900');
check(!s900.isLogist && !s900.all && s900.groupIds.size === 0 && eqSet(s900.logistIds, ['900']), 'не логист: ничего лишнего');
check(orgScopeFor(org0, null).logistIds.size === 0, 'без bitrix id — пусто');

// ── ручные правки главнее ────────────────────────────────────────────────────────────────
const M = (kind: OrgLink['kind'], subject: string, object: string, effect: OrgLink['effect']): OrgLink => ({ source: 'manual', kind, subject, object, effect });
const manual: OrgLink[] = [
  M('project', '212', '10', 'deny'),      // снять проект, данный посевом
  M('project', '212', '113', 'grant'),    // дать чужой проект
  M('logist', '310', '320', 'grant'),     // подчинить 320 логисту 310
  M('role', '230', '*', 'deny'),          // исключить курьера целиком
  M('role', '900', 'head', 'grant'),      // COO — руководитель логистики целиком
  M('project', '220', '7', 'grant'),      // совпадает с посевом
  M('project', '310', '7', 'deny'),       // запрет без связи в посеве
];
const org1 = effectiveOrg([...seed.links, ...manual]);
check(eqSet(orgScopeFor(org1, '212').groupIds, [113]), 'deny снимает проект посева, grant добавляет чужой');
check(orgScopeFor(org1, '310').logistIds.has('320') && orgScopeFor(org1, '310').isLogistLead, 'ручной подчинённый → руководитель');
check(!orgScopeFor(org1, '200').logistIds.has('230'), 'исключённый целиком пропал и из подчинённых руководителя');
check(!orgScopeFor(org1, '230').isLogist, 'исключённый целиком — не логист');
check(orgScopeFor(org1, '900').all, 'ручной head → all');
check(orgScopeFor(org1, '200').groupIds.has(10), 'deny у одного логиста не снимает проект у руководителя, если он есть у другого подчинённого');

// повторный посев не отменяет ручное (ручные хранятся отдельно, посев заменяет только bitrix)
const org2 = effectiveOrg([...seedFromBitrix({ departments, users, projects, projectMembers, positionPatterns: ['логист', 'снабж'] }).links, ...manual]);
check(eqSet(orgScopeFor(org2, '212').groupIds, [113]), 'после повторного посева ручные правки на месте');

// статусы ручных правок относительно посева
const seedKeys = new Set(seed.links.map(linkKey));
const seedSubjects = linkedPeople(seed.links);
check(manualStatus(manual[0], seedKeys, seedSubjects) === 'overrides', 'статус: deny посева → overrides');
check(manualStatus(manual[1], seedKeys, seedSubjects) === 'adds', 'статус: grant нового → adds');
check(manualStatus(manual[3], seedKeys, seedSubjects) === 'overrides', 'статус: исключение человека из посева → overrides');
check(manualStatus(manual[5], seedKeys, seedSubjects) === 'redundant', 'статус: grant как в посеве → redundant');
check(manualStatus(manual[6], seedKeys, seedSubjects) === 'blocks', 'статус: deny без посева → blocks');

// циклы подчинения не вешают и не дают «себя в подчинённых»
const cyc = effectiveOrg([M('logist', '1', '2', 'grant'), M('logist', '2', '1', 'grant'), M('logist', '3', '3', 'grant')]);
check(eqSet(orgScopeFor(cyc, '1').logistIds, ['1', '2']), 'цикл подчинения безопасен');
check(!cyc.subordinates.has('3'), 'сам себе не подчинённый');

// ── canSeeTask ──────────────────────────────────────────────────────────────────────────
const S = (p: Partial<LogistScope>): LogistScope => ({
  me: '212', all: false, groupIds: new Set(), logistIds: new Set(['212']), managerIds: new Set(['212']), isLogist: true, isLogistLead: false, ...p,
});
const T = { groupId: 10, responsibleId: '500', createdBy: '600' };
check(!canSeeTask(S({}), T), 'чужая задача чужого проекта не видна');
check(canSeeTask(S({ groupIds: new Set([10]) }), T), 'задача своего проекта видна');
check(canSeeTask(S({}), { ...T, responsibleId: '212' }), 'свою (исполнитель) видно');
check(canSeeTask(S({}), { ...T, auditors: ['212'] }) && canSeeTask(S({}), { ...T, accomplices: ['212'] }), 'наблюдатель/соисполнитель видит');
check(canSeeTask(S({ logistIds: new Set(['212', '500']) }), T), 'руководитель видит задачи подчинённого');
check(canSeeTask(S({ managerIds: new Set(['600']) }), T), 'РОП видит задачи менеджера зоны');
check(canSeeTask(S({ managerIds: 'all' }), T) && canSeeTask(S({ all: true }), T), 'all / все менеджеры');
check(!canSeeTask(S({ me: null, logistIds: new Set(), managerIds: new Set() }), { groupId: null, responsibleId: null, createdBy: null }), 'без привязки — ничего');

console.log(`logist-org: ${passed} ok, ${failures} fail`);
if (failures) process.exit(1);

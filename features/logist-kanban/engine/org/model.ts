// Оргструктура логистики — ЧИСТЫЕ функции (без БД и Битрикса): посев из отделов/проектов, наложение ручных правок,
// видимость логистической части logistScope. Тест — features/logist-kanban/engine/org/model.test.ts.
//
// Модель (миграция 313): связи «субъект → объект» двух источников — посев ('bitrix') и ручные ('manual': grant/deny).
// Ручное главнее: deny снимает связь посева и переживает следующий посев; grant добавляет то, чего нет в Битриксе.
//   role    → 'logist' | 'lead' | 'head' | '*' (deny '*' — исключить человека целиком)
//   project → group_id проекта (задачи проекта видны)
//   logist  → bitrix id подчинённого (руководитель видит его задачи и его проекты, транзитивно)

export type OrgRole = 'logist' | 'lead' | 'head';
export type LinkKind = 'role' | 'project' | 'logist';
export type LinkSource = 'bitrix' | 'manual';
export type LinkEffect = 'grant' | 'deny';

export interface OrgLink {
  source: LinkSource;
  kind: LinkKind;
  subject: string;
  object: string;
  effect: LinkEffect;
  reason?: string | null;
}

export const ROLE_LABEL: Record<OrgRole, string> = {
  logist: 'логист',
  lead: 'руководитель логистов',
  head: 'руководитель логистики (видит всё)',
};

export const linkKey = (l: Pick<OrgLink, 'kind' | 'subject' | 'object'>) => `${l.kind}|${l.subject}|${l.object}`;

// ── эффективная оргструктура ─────────────────────────────────────────────────────────────

export interface EffectiveOrg {
  /** Люди в оргструктуре с ролями (пустой набор ролей не бывает — такие не попадают). */
  roles: Map<string, Set<OrgRole>>;
  /** Свои проекты человека. */
  projects: Map<string, Set<number>>;
  /** Прямые подчинённые руководителя. */
  subordinates: Map<string, Set<string>>;
  /** Исключены вручную целиком (deny role '*'). */
  excluded: Set<string>;
}

/** Посев ∪ ручные grant − ручные deny; исключённые целиком выпадают и как субъект, и как подчинённый. */
export function effectiveOrg(links: readonly OrgLink[]): EffectiveOrg {
  const granted = new Map<string, OrgLink>();
  const denied = new Set<string>();
  const excluded = new Set<string>();
  for (const l of links) {
    if (l.source === 'manual' && l.effect === 'deny') {
      if (l.kind === 'role' && l.object === '*') excluded.add(l.subject);
      else denied.add(linkKey(l));
    }
  }
  for (const l of links) {
    if (l.effect !== 'grant') continue;
    const k = linkKey(l);
    if (denied.has(k) || excluded.has(l.subject)) continue;
    if (l.kind === 'logist' && (excluded.has(l.object) || l.object === l.subject)) continue;
    granted.set(k, l);
  }
  const roles = new Map<string, Set<OrgRole>>();
  const projects = new Map<string, Set<number>>();
  const subordinates = new Map<string, Set<string>>();
  const add = <T,>(m: Map<string, Set<T>>, k: string, v: T) => { let s = m.get(k); if (!s) m.set(k, s = new Set()); s.add(v); };
  for (const l of granted.values()) {
    if (l.kind === 'role') {
      if (l.object === 'logist' || l.object === 'lead' || l.object === 'head') add(roles, l.subject, l.object);
    } else if (l.kind === 'project') {
      const g = Number(l.object);
      if (Number.isInteger(g) && g > 0) add(projects, l.subject, g);
    } else if (l.kind === 'logist') {
      add(subordinates, l.subject, l.object);
    }
  }
  return { roles, projects, subordinates, excluded };
}

/** Все подчинённые руководителя транзитивно (без него самого; циклы не страшны). */
export function allSubordinates(org: EffectiveOrg, lead: string): Set<string> {
  const out = new Set<string>();
  const stack = [...(org.subordinates.get(lead) ?? [])];
  while (stack.length) {
    const x = stack.pop()!;
    if (x === lead || out.has(x)) continue;
    out.add(x);
    for (const y of org.subordinates.get(x) ?? []) stack.push(y);
  }
  return out;
}

export interface OrgScopePart {
  all: boolean;
  groupIds: Set<number>;
  logistIds: Set<string>;
  isLogist: boolean;
  isLogistLead: boolean;
}

/** Логистическая часть видимости человека по оргструктуре (без прав приложения и иерархии продаж). */
export function orgScopeFor(org: EffectiveOrg, me: string | null): OrgScopePart {
  if (!me || org.excluded.has(me)) {
    return { all: false, groupIds: new Set(), logistIds: new Set(me ? [me] : []), isLogist: false, isLogistLead: false };
  }
  const roles = org.roles.get(me) ?? new Set<OrgRole>();
  const subs = allSubordinates(org, me);
  const groupIds = new Set<number>(org.projects.get(me) ?? []);
  for (const s of subs) for (const g of org.projects.get(s) ?? []) groupIds.add(g);
  const all = roles.has('head');
  return {
    all,
    groupIds,
    logistIds: new Set([me, ...subs]),
    isLogist: roles.has('logist') || (org.projects.get(me)?.size ?? 0) > 0,
    isLogistLead: all || roles.has('lead') || subs.size > 0,
  };
}

// ── посев из Битрикса ────────────────────────────────────────────────────────────────────

export interface SeedDept { id: string; name: string; parent: string | null; head: string | null }
export interface SeedUser { id: string; name: string | null; position: string | null; active: boolean; deptIds: string[] }
export interface SeedProject { groupId: number; name: string }

export interface SeedInput {
  departments: readonly SeedDept[];
  /** Активные сотрудники поддерева + участники проектов (неактивные пропускаются). */
  users: ReadonlyMap<string, SeedUser>;
  projects: readonly SeedProject[];
  /** group_id → bitrix id участников проекта (sonet_group.user.get). */
  projectMembers: ReadonlyMap<number, readonly string[]>;
  /** Корни поддерева логистики («Отдел снабжения»). Пусто — найти по названию (findSupplyRoots). */
  rootDeptIds?: readonly string[];
  /** Правило «логист по должности» (recipients.ts): подстроки должности, без регистра, ё = е. */
  positionPatterns: readonly string[];
}

export interface SeedPerson {
  bitrixId: string;
  name: string | null;
  position: string | null;
  deptNames: string[];
  inSupplyDept: boolean;
}

export interface SeedDiagnostics {
  rootDepts: string[];
  supplyDepts: number;
  /** Отделы поддерева с сотрудниками, не сопоставленные ни с одним проектом по названию. */
  deptsWithoutProject: string[];
  /** Проекты, по которым посев не нашёл ни одного логиста. */
  projectsWithoutLogist: number[];
  /** Участники проектов вне отдела снабжения, не прошедшие правило по должности (не логисты). */
  membersNotLogist: { bitrixId: string; projects: number[]; position: string | null }[];
  /** Сотрудники отдела снабжения без роли (курьеры, склад и т.п. — нет проекта и должность не логистская). */
  supplyPeopleWithoutRole: string[];
  /** Проекты, участников которых Битрикс не отдал (нет прав вебхука и т.п.): «название: ошибка». */
  projectsUnread: string[];
}

export interface SeedResult {
  people: SeedPerson[];
  links: OrgLink[];
  diagnostics: SeedDiagnostics;
}

/** Нормализация для сравнения названий: нижний регистр, ё → е, только буквы и цифры. */
export const normName = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]/g, '');
const normPos = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();

export function positionIsLogist(position: string | null | undefined, patterns: readonly string[]): boolean {
  const p = normPos(position);
  if (!p) return false;
  return patterns.some(x => { const n = normPos(x); return !!n && p.includes(n); });
}

/** Корни: отделы, чьё название содержит «снабжен» или «логист», и чей родитель — не такой же отдел. */
export function findSupplyRoots(depts: readonly SeedDept[]): string[] {
  const hit = (d: SeedDept) => /снабжен|логистик/i.test(d.name.replace(/ё/g, 'е'));
  const byId = new Map(depts.map(d => [d.id, d]));
  return depts.filter(d => {
    if (!hit(d)) return false;
    for (let p = d.parent ? byId.get(d.parent) : undefined, guard = 0; p && guard < 50; p = p.parent ? byId.get(p.parent) : undefined, guard++) {
      if (hit(p)) return false;
    }
    return true;
  }).map(d => d.id);
}

export function seedFromBitrix(inp: SeedInput): SeedResult {
  const byId = new Map(inp.departments.map(d => [d.id, d]));
  const children = new Map<string, SeedDept[]>();
  for (const d of inp.departments) if (d.parent) { const a = children.get(d.parent) ?? []; a.push(d); children.set(d.parent, a); }
  const roots = (inp.rootDeptIds?.length ? [...inp.rootDeptIds] : findSupplyRoots(inp.departments)).filter(id => byId.has(id));
  const rootSet = new Set(roots);

  // поддерево
  const subtree = new Set<string>();
  const stack = [...roots];
  while (stack.length) {
    const id = stack.pop()!;
    if (subtree.has(id)) continue;
    subtree.add(id);
    for (const c of children.get(id) ?? []) stack.push(c.id);
  }

  const active = (id: string | null | undefined): id is string => !!id && id !== '0' && inp.users.get(id)?.active === true;
  const members = new Map<string, string[]>();      // dept → активные сотрудники
  for (const u of inp.users.values()) {
    if (!u.active) continue;
    for (const d of u.deptIds) if (subtree.has(d)) { const a = members.get(d) ?? []; a.push(u.id); members.set(d, a); }
  }
  const headOf = (d: SeedDept | undefined) => (d && active(d.head) ? d.head : null);

  // кто в поддереве (сотрудник или начальник отдела поддерева)
  const inSupply = new Set<string>();
  for (const id of subtree) {
    for (const m of members.get(id) ?? []) inSupply.add(m);
    const h = headOf(byId.get(id));
    if (h) inSupply.add(h);
  }
  const rootHeads = new Set(roots.map(r => headOf(byId.get(r))).filter((x): x is string => !!x));

  const links = new Map<string, OrgLink>();
  const grant = (kind: LinkKind, subject: string, object: string, reason: string) => {
    const l: OrgLink = { source: 'bitrix', kind, subject, object, effect: 'grant', reason };
    const k = linkKey(l);
    if (!links.has(k)) links.set(k, l);
  };

  // начальники: подчинённые = сотрудники отдела + «действующие начальники» дочерних отделов
  // (у дочернего без начальника — спускаемся к его сотрудникам и дальше)
  const effectiveHeads = (deptId: string, depth = 0): string[] => {
    if (depth > 30) return [];
    const d = byId.get(deptId);
    const h = headOf(d);
    if (h) return [h];
    const out = [...(members.get(deptId) ?? [])];
    for (const c of children.get(deptId) ?? []) out.push(...effectiveHeads(c.id, depth + 1));
    return out;
  };
  for (const id of subtree) {
    const d = byId.get(id)!;
    const h = headOf(d);
    if (!h) continue;
    const subs = new Set<string>(members.get(id) ?? []);
    for (const c of children.get(id) ?? []) for (const x of effectiveHeads(c.id)) subs.add(x);
    subs.delete(h);
    // начальник вышестоящего отдела, числящийся сотрудником дочернего (в Битриксе так бывает: начальник филиала
    // стоит в отделе-проекте), — не подчинённый начальника этого отдела, иначе подчинение замыкается в кольцо
    for (let a = d.parent ? byId.get(d.parent) : undefined, guard = 0; a && guard < 50; a = a.parent ? byId.get(a.parent) : undefined, guard++) {
      const ah = headOf(a);
      if (ah) subs.delete(ah);
    }
    for (const s of subs) grant('logist', h, s, `начальник отдела «${d.name}»`);
    if (rootSet.has(id)) grant('role', h, 'head', `начальник отдела «${d.name}»`);
    else if (subs.size) grant('role', h, 'lead', `начальник отдела «${d.name}»`);
  }

  // проекты: (а) отдел поддерева с тем же названием, что у проекта; (б) участник проекта
  const projByName = new Map(inp.projects.map(p => [normName(p.name), p.groupId]));
  const deptsWithoutProject: string[] = [];
  for (const id of subtree) {
    const d = byId.get(id)!;
    const g = projByName.get(normName(d.name));
    const people = new Set(members.get(id) ?? []);
    const h = headOf(d);
    if (g === undefined) {
      if (!rootSet.has(id) && people.size && !(children.get(id)?.length)) deptsWithoutProject.push(d.name);
      continue;
    }
    if (h) people.add(h);
    for (const p of people) if (!rootHeads.has(p)) grant('project', p, String(g), `отдел «${d.name}»`);
  }

  const membersNotLogist = new Map<string, { bitrixId: string; projects: number[]; position: string | null }>();
  const projectIds = new Set(inp.projects.map(p => p.groupId));
  for (const [g, ids] of inp.projectMembers) {
    if (!projectIds.has(g)) continue;
    for (const id of new Set(ids)) {
      if (!active(id) || rootHeads.has(id)) continue;
      const u = inp.users.get(id)!;
      if (inSupply.has(id) || positionIsLogist(u.position, inp.positionPatterns)) {
        grant('project', id, String(g), 'участник проекта');
      } else {
        const e = membersNotLogist.get(id) ?? { bitrixId: id, projects: [], position: u.position };
        e.projects.push(g);
        membersNotLogist.set(id, e);
      }
    }
  }

  // роль «логист»: есть свой проект, ИЛИ сотрудник отдела снабжения с логистской должностью
  const hasProject = new Set([...links.values()].filter(l => l.kind === 'project').map(l => l.subject));
  const supplyPeopleWithoutRole: string[] = [];
  for (const id of new Set([...inSupply, ...hasProject])) {
    if (rootHeads.has(id)) continue;
    const u = inp.users.get(id);
    if (hasProject.has(id)) grant('role', id, 'logist', inSupply.has(id) ? 'отдел снабжения, есть проект' : 'участник проекта, должность');
    else if (positionIsLogist(u?.position, inp.positionPatterns)) grant('role', id, 'logist', 'отдел снабжения, должность');
    else if (![...links.values()].some(l => l.subject === id && l.kind === 'role')) supplyPeopleWithoutRole.push(id);
  }

  // справочник людей: отдел снабжения + все логисты из проектов + не-логисты из проектов (для поиска и ручного включения)
  const deptPath = (id: string): string => {
    const parts: string[] = [];
    for (let d = byId.get(id), guard = 0; d && guard < 50; d = d.parent ? byId.get(d.parent) : undefined, guard++) {
      parts.unshift(d.name);
      if (rootSet.has(d.id)) break;
    }
    return parts.join(' / ');
  };
  const peopleIds = new Set<string>([...inSupply, ...hasProject, ...membersNotLogist.keys()]);
  const people: SeedPerson[] = [...peopleIds].map(id => {
    const u = inp.users.get(id);
    const depts = (u?.deptIds ?? []).filter(d => byId.has(d));
    const headed = inp.departments.filter(d => d.head === id && subtree.has(d.id)).map(d => d.id);
    return {
      bitrixId: id,
      name: u?.name ?? null,
      position: u?.position ?? null,
      deptNames: [...new Set([...depts, ...headed])].map(d => (subtree.has(d) ? deptPath(d) : byId.get(d)!.name)),
      inSupplyDept: inSupply.has(id),
    };
  }).sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '', 'ru'));

  const withLogist = new Set<number>();
  const roleLogist = new Set([...links.values()].filter(l => l.kind === 'role' && l.object === 'logist').map(l => l.subject));
  for (const l of links.values()) if (l.kind === 'project' && roleLogist.has(l.subject)) withLogist.add(Number(l.object));

  return {
    people,
    links: [...links.values()],
    diagnostics: {
      rootDepts: roots.map(r => byId.get(r)!.name),
      supplyDepts: subtree.size,
      deptsWithoutProject: deptsWithoutProject.sort((a, b) => a.localeCompare(b, 'ru')),
      projectsWithoutLogist: inp.projects.map(p => p.groupId).filter(g => !withLogist.has(g)),
      membersNotLogist: [...membersNotLogist.values()],
      supplyPeopleWithoutRole,
      projectsUnread: [],
    },
  };
}

// ── сравнение ручных правок с посевом (для экрана) ───────────────────────────────────────

export type ManualStatus =
  | 'adds'        // grant, которого нет в посеве — ручное добавление
  | 'redundant'   // grant, который совпадает с посевом — можно убрать
  | 'overrides'   // deny, снимающий связь посева
  | 'blocks';     // deny без связи в посеве — сейчас ничего не меняет, но не даст посеву её вернуть

/** Все, кто фигурирует в связях (как субъект или как подчинённый). */
export function linkedPeople(links: readonly OrgLink[]): Set<string> {
  const out = new Set<string>();
  for (const l of links) { out.add(l.subject); if (l.kind === 'logist') out.add(l.object); }
  return out;
}

/** seedPeople — linkedPeople(связи посева). */
export function manualStatus(l: OrgLink, seedKeys: ReadonlySet<string>, seedPeople: ReadonlySet<string>): ManualStatus {
  if (l.effect === 'grant') return seedKeys.has(linkKey(l)) ? 'redundant' : 'adds';
  if (l.kind === 'role' && l.object === '*') return seedPeople.has(l.subject) ? 'overrides' : 'blocks';
  return seedKeys.has(linkKey(l)) ? 'overrides' : 'blocks';
}

export const MANUAL_STATUS_LABEL: Record<ManualStatus, string> = {
  adds: 'добавлено вручную',
  redundant: 'совпадает с Битриксом — можно убрать',
  overrides: 'перекрывает Битрикс',
  blocks: 'запрет на будущее (в Битриксе сейчас нет)',
};

// ── выбор исполнителя в форме «Запрос логисту» (16.12) ───────────────────────────────────

export interface PickableLogist {
  bitrixId: string;
  name: string;
  /** главная роль: логист / руководитель логистов / руководитель логистики */
  role: OrgRole;
  /** ведёт проект выбранной очереди (сам или через подчинённых — для руководителя) */
  inQueue: boolean;
}

const ROLE_RANK: Record<OrgRole, number> = { logist: 0, lead: 1, head: 2 };

/** Кого можно поставить исполнителем: логисты оргструктуры + их руководители (+ head). Сверху — кто ведёт проект
 *  очереди (groupId): сначала логисты этого проекта, потом их руководители; дальше остальные по роли и имени.
 *  Уволенных (active=false) и исключённых нет. names — справочник logist_org_people. */
export function pickableLogists(
  org: EffectiveOrg, people: ReadonlyMap<string, { name: string | null; active: boolean }>, groupId: number | null,
  /** 'heads' — «Задача руководителю логистики» (17.12, правка владельца): руководители логистики (head) в самом верху,
   *  затем руководители логистов, затем логисты; очередь не учитывается. */
  order: 'queue' | 'heads' = 'queue',
): PickableLogist[] {
  const out: PickableLogist[] = [];
  for (const [id, roles] of org.roles) {
    if (org.excluded.has(id) || !roles.size) continue;
    const p = people.get(id);
    if (p && !p.active) continue;
    const role = [...roles].sort((a, b) => ROLE_RANK[a] - ROLE_RANK[b])[0]!;
    let inQueue = false;
    if (groupId != null) {
      if (org.projects.get(id)?.has(groupId)) inQueue = true;
      else if (role !== 'logist') for (const s of allSubordinates(org, id)) if (org.projects.get(s)?.has(groupId)) { inQueue = true; break; }
    }
    out.push({ bitrixId: id, name: p?.name?.trim() || `id ${id}`, role, inQueue });
  }
  if (order === 'heads') return out.sort((a, b) => ROLE_RANK[b.role] - ROLE_RANK[a.role] || a.name.localeCompare(b.name, 'ru'));
  return out.sort((a, b) => Number(b.inQueue) - Number(a.inQueue) || ROLE_RANK[a.role] - ROLE_RANK[b.role] || a.name.localeCompare(b.name, 'ru'));
}

/** Закреплены первыми в форме «Задача руководителю логистики» — решение владельца 17.12: «у Балацырь и Тимошенко
 *  (руководители логистики) высший приоритет. Остальные логисты ниже». В оргструктуре у них роль 'lead' (как у
 *  начальников отделов), поэтому порядок — явным списком: 1998 Балацырь, 1999 Тимошенко (сверено оркестратором по проду).
 *  Нет в logisticsPeople (уволен/исключён) — просто пропускаются. */
export const LOGISTICS_TOP_IDS: readonly string[] = ['1998', '1999'];

/** Список для формы «Задача руководителю логистики» из logisticsPeople() (people.ts — общий «кто логист» с Задачником):
 *  сначала LOGISTICS_TOP_IDS (в их порядке), дальше head, затем руководители логистов, затем логисты; уволенные (active=false) — нет. */
export function logistsHeadsFirst(
  roles: ReadonlyMap<string, readonly OrgRole[]>, people: ReadonlyMap<string, { name: string | null; active: boolean }>,
): PickableLogist[] {
  const out: PickableLogist[] = [];
  for (const [id, rs] of roles) {
    const p = people.get(id);
    if (!rs.length || (p && !p.active)) continue;
    const role = [...rs].sort((a, b) => ROLE_RANK[b] - ROLE_RANK[a])[0]!;
    out.push({ bitrixId: id, name: p?.name?.trim() || `id ${id}`, role, inQueue: false });
  }
  const top = (id: string) => { const k = LOGISTICS_TOP_IDS.indexOf(id); return k < 0 ? Infinity : k; };
  return out.sort((a, b) => top(a.bitrixId) - top(b.bitrixId) || ROLE_RANK[b.role] - ROLE_RANK[a.role] || a.name.localeCompare(b.name, 'ru'));
}

// Сборка экрана «Оргструктура логистики» (GET /api/logist-kanban/org): люди с итоговыми ролями/проектами/подчинёнными,
// что каждый видит, проекты с логистами, ручные правки с отметкой расхождения с посевом, итог последнего посева.
import type { OrgLinkView, OrgPerson, OrgProject, OrgResponse } from './contract';
import { effectiveOrg, linkKey, linkedPeople, manualStatus, orgScopeFor, type OrgRole } from './model';
import { loadLinks, loadPeople, loadProjects, loadSeedMeta, type StoredLink } from './repo';

const byNum = (a: number, b: number) => a - b;

export async function buildOrgView(): Promise<OrgResponse> {
  const [links, peopleRows, projectRows, meta] = await Promise.all([loadLinks(), loadPeople(), loadProjects(), loadSeedMeta()]);
  const org = effectiveOrg(links);
  const seed = links.filter(l => l.source === 'bitrix');
  const seedKeys = new Set(seed.map(linkKey));
  const seedPeople = linkedPeople(seed);

  const toView = (l: StoredLink): OrgLinkView => ({
    source: l.source, kind: l.kind, subject: l.subject, object: l.object, effect: l.effect, reason: l.reason ?? null,
    createdBy: l.createdBy, createdAt: l.createdAt,
    ...(l.source === 'manual' ? { status: manualStatus(l, seedKeys, seedPeople) } : {}),
  });

  // люди: справочник + все, кто упомянут в связях (даже если посев их не знает)
  const rows = new Map(peopleRows.map(p => [p.bitrix_id, p]));
  for (const id of linkedPeople(links)) if (!rows.has(id)) rows.set(id, { bitrix_id: id, name: null, work_position: null, active: true, dept_names: [], in_supply_dept: false });

  const people: OrgPerson[] = [...rows.values()].map(p => {
    const s = orgScopeFor(org, p.bitrix_id);
    return {
      bitrixId: p.bitrix_id, name: p.name, position: p.work_position, deptNames: p.dept_names ?? [],
      inSupplyDept: p.in_supply_dept, active: p.active,
      roles: [...(org.roles.get(p.bitrix_id) ?? [])].sort() as OrgRole[],
      excluded: org.excluded.has(p.bitrix_id),
      projects: [...(org.projects.get(p.bitrix_id) ?? [])].sort(byNum),
      subordinates: [...(org.subordinates.get(p.bitrix_id) ?? [])],
      sees: { all: s.all, groupIds: [...s.groupIds].sort(byNum), logistIds: [...s.logistIds].filter(x => x !== p.bitrix_id) },
    };
  }).sort((a, b) => (a.name ?? `~${a.bitrixId}`).localeCompare(b.name ?? `~${b.bitrixId}`, 'ru'));

  const logistsOf = new Map<number, string[]>();
  for (const [id, gs] of org.projects) for (const g of gs) logistsOf.set(g, [...(logistsOf.get(g) ?? []), id]);
  const projects: OrgProject[] = projectRows.map(p => ({ groupId: p.group_id, name: p.name, active: p.active, logists: logistsOf.get(p.group_id) ?? [] }));

  return {
    people,
    projects,
    manual: links.filter(l => l.source === 'manual').map(toView)
      .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '')),
    seedLinks: seed.map(toView),
    seed: {
      at: meta.at ?? null, by: meta.by ?? null, error: meta.error ?? null,
      stats: meta.stats ?? null, diagnostics: meta.diagnostics ?? null,
    },
    fallback: links.length === 0,
  };
}

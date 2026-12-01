// Дерево оргструктуры ДО менеджеров (поддерево «Отдел продаж», только manager*-аккаунты, пустые отделы вырезаны).
// Вынесено из /api/settings/bots/scenarios/org-tree — им же пользуется фильтр «Висяков» канбана РОПа.
import { analyticsDb, systemDb } from '@/lib/db/clients';
import type { OrgTreeNode } from './salesOrgTreeTypes';

export type { OrgTreeNode };

export async function buildSalesOrgTree(): Promise<OrgTreeNode[]> {
  const [depts, people, logins] = await Promise.all([
    analyticsDb().query<{ id: string; bitrix_department_id: string; name: string; parent_bitrix_department_id: string | null }>(
      `SELECT id, bitrix_department_id, name, parent_bitrix_department_id FROM sa.departments WHERE is_active = true ORDER BY name`),
    analyticsDb().query<{ manager_bitrix_user_id: string; manager_name: string; department_id: string | null }>(
      `SELECT manager_bitrix_user_id, manager_name, department_id::text AS department_id FROM sa.org_resolved_hierarchy WHERE is_active = true`),
    systemDb().query<{ bitrix_user_id: string; bitrix_login: string | null }>(
      `SELECT bitrix_user_id::text AS bitrix_user_id, bitrix_login FROM employees WHERE is_active = true`),
  ]);
  const isManager = new Map(logins.rows.map(r => [r.bitrix_user_id, (r.bitrix_login ?? '').toLowerCase().startsWith('manager')]));

  const nodes = new Map<string, OrgTreeNode>();
  const byUuid = new Map<string, OrgTreeNode>();
  for (const d of depts.rows) {
    const n: OrgTreeNode = { id: d.id, bitrixId: d.bitrix_department_id, name: d.name, children: [], managers: [] };
    nodes.set(d.bitrix_department_id, n); byUuid.set(d.id, n);
  }
  const roots: OrgTreeNode[] = [];
  for (const d of depts.rows) {
    const n = nodes.get(d.bitrix_department_id)!;
    const parent = d.parent_bitrix_department_id ? nodes.get(d.parent_bitrix_department_id) : undefined;
    (parent ? parent.children : roots).push(n);
  }
  for (const p of people.rows) {
    if (!isManager.get(p.manager_bitrix_user_id)) continue;
    const dept = p.department_id ? byUuid.get(p.department_id) : undefined;
    if (dept) dept.managers.push({ bitrixId: Number(p.manager_bitrix_user_id), name: p.manager_name });
  }
  const prune = (list: OrgTreeNode[]): OrgTreeNode[] => list
    .map(n => ({ ...n, children: prune(n.children), managers: n.managers.sort((a, b) => a.name.localeCompare(b.name, 'ru')) }))
    .filter(n => n.children.length > 0 || n.managers.length > 0);

  const findSales = (list: OrgTreeNode[]): OrgTreeNode | undefined => {
    for (const n of list) { if (n.name === 'Отдел продаж') return n; const hit = findSales(n.children); if (hit) return hit; }
    return undefined;
  };
  const sales = findSales(roots);
  // Корни пикера — подотделы «Отдела продаж»; менеджеры, висящие прямо на нём (СПб),
  // — отдельным узлом, чтобы не потеряться.
  const salesTree = sales
    ? [...sales.children, ...(sales.managers.length ? [{ ...sales, children: [], name: 'Отдел продаж (напрямую)' }] : [])]
    : roots;
  return prune(salesTree);
}

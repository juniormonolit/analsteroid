import { NextResponse, type NextRequest } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { analyticsDb } from '@/lib/db/clients';
import { getSessionScope, type SessionScope } from '@/lib/org/sessionScope';
import { assignCitiesSafe } from '@/lib/org/deptCities';

interface DeptNode {
  id: string;
  bitrixId: string;
  name: string;
  parentBitrixId: string | null;
  children: DeptNode[];
  /** Город — первый уровень пикера (задача #14083, lib/org/deptCities). */
  city?: string;
  /** Только с ?withManagers=1 (задача 19.12): активные люди отдела — для выбора поштучно. */
  managers?: { id: string; name: string }[];
}

// Аудит 09.09 («Главные дыры» п.4): пикер отделов отдавал всё поддерево продаж
// любой сессии. Требование владельца — неподконтрольных отделов в пикере быть не
// должно вовсе. Узлы дерева несут uuid (id) — режем набором scope.deptIds (корни
// среза + потомки); узел вне среза, у которого потомки в срезе (корень среза
// глубже), заменяется своими допустимыми детьми, чтобы форма {tree} осталась.
function pruneToScope(nodes: DeptNode[], scope: SessionScope): DeptNode[] {
  if (scope.kind === 'all') return nodes;
  if (scope.kind === 'self') return [];
  const out: DeptNode[] = [];
  for (const n of nodes) {
    const kids = pruneToScope(n.children, scope);
    if (scope.deptIds.has(n.id)) out.push({ ...n, children: kids });
    else out.push(...kids);
  }
  return out;
}

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const scope = await getSessionScope(session);

  // Оргструктура переехала в sa (задача Серёги 13.07): читаем из analyticsDb.
  const db = analyticsDb();
  const res = await db.query<{
    id: string; bitrix_department_id: string; name: string; parent_bitrix_department_id: string | null;
  }>(`SELECT id, bitrix_department_id, name, parent_bitrix_department_id
      FROM sa.departments WHERE is_active = true ORDER BY name`);

  const nodes = new Map<string, DeptNode>();
  for (const r of res.rows) {
    nodes.set(r.bitrix_department_id, {
      id: r.id, bitrixId: r.bitrix_department_id, name: r.name,
      parentBitrixId: r.parent_bitrix_department_id, children: [],
    });
  }

  // Менеджеры отделов (фильтр «Отделы» с выбором поштучно, задача 19.12). Те же строки, что
  // фильтр берёт на сервере (sa.org_resolved_hierarchy, is_active): уволенных нет ни в
  // выборе, ни в расчёте. Права — дерево ниже режется срезом, менеджеры — ещё и его списком.
  if (req.nextUrl.searchParams.get('withManagers') === '1') {
    const byUuid = new Map([...nodes.values()].map(n => [n.id, n]));
    const people = await db.query<{ id: string; name: string | null; department_id: string }>(
      `SELECT DISTINCT manager_bitrix_user_id::text AS id, manager_name AS name, department_id::text AS department_id
         FROM sa.org_resolved_hierarchy
        WHERE is_active = true AND department_id IS NOT NULL`);
    for (const p of people.rows) {
      if (!/^\d+$/.test(p.id)) continue;
      if (scope.kind !== 'all' && !scope.managerIds.has(p.id)) continue;
      const n = byUuid.get(p.department_id);
      if (n) (n.managers ??= []).push({ id: p.id, name: p.name?.trim() || `#${p.id}` });
    }
    for (const n of nodes.values()) n.managers?.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }

  const roots: DeptNode[] = [];
  for (const node of nodes.values()) {
    if (node.parentBitrixId && nodes.has(node.parentBitrixId)) {
      nodes.get(node.parentBitrixId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  // Only expose the "Отдел продаж" subtree — exclude HR, marketing, logistics, etc.
  const salesRoot = roots.flatMap(r => r.children).find(n => n.name === 'Отдел продаж')
    ?? roots.find(n => n.name === 'Отдел продаж');
  const salesTree = salesRoot ? salesRoot.children : roots;

  // Город считается по всем людям подразделения и до среза прав — он не зависит от того, кто смотрит.
  await assignCitiesSafe(salesTree, async () => {
    const branches = await db.query<{ department_id: string; branch: string | null; count: number }>(
      `SELECT department_id::text AS department_id, branch, count(DISTINCT manager_bitrix_user_id)::int AS count
         FROM sa.org_resolved_hierarchy
        WHERE is_active = true AND department_id IS NOT NULL
        GROUP BY 1, 2`);
    return branches.rows.map(b => ({ departmentId: b.department_id, branch: b.branch, count: b.count }));
  });

  return NextResponse.json({ tree: pruneToScope(salesTree, scope) });
}

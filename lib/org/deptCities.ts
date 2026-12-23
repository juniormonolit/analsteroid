// Первый уровень фильтра «Отделы и менеджеры» — город (задача #14083). Это ТОЛЬКО уровень
// показа: в выборе, URL и настройках по-прежнему id отделов и токены менеджеров, id у города нет.
//
// Привязка берётся из оргструктуры (sa.org_resolved_hierarchy.branch), а не из списка названий:
// подразделение под «Отделом продаж» целиком относится к филиалу большинства своих людей.
// Город проставляется на всё поддерево, чтобы он не терялся, когда срез прав показывает
// вложенный отдел верхней строкой.

/** Порядок = порядок строк в фильтре. */
export const CITIES = [
  { branch: 'СПб', name: 'Санкт-Петербург' },
  { branch: 'Москва/МО', name: 'Москва' },
  { branch: 'Краснодар', name: 'Краснодар' },
] as const;

export interface CityTreeNode {
  id: string;
  children?: CityTreeNode[];
  city?: string;
}

export interface BranchCount { departmentId: string; branch: string | null; count: number }

const rank = (branch: string) => {
  const i = CITIES.findIndex(c => c.branch === branch);
  return i < 0 ? CITIES.length : i;
};

/** Проставляет `city` узлам. `units` — подразделения прямо под «Отделом продаж», ДО среза прав. */
export function assignCities(units: CityTreeNode[], counts: readonly BranchCount[]): void {
  const byDept = new Map<string, BranchCount[]>();
  for (const c of counts) byDept.set(c.departmentId, [...(byDept.get(c.departmentId) ?? []), c]);

  const subtree = (n: CityTreeNode): CityTreeNode[] => [n, ...(n.children ?? []).flatMap(subtree)];

  for (const unit of units) {
    const nodes = subtree(unit);
    const total = new Map<string, number>();
    for (const n of nodes) {
      for (const c of byDept.get(n.id) ?? []) {
        if (c.branch) total.set(c.branch, (total.get(c.branch) ?? 0) + c.count);
      }
    }
    // Поровну людей — берём филиал, стоящий раньше в CITIES: порядок строк из БД на город не влияет.
    const main = [...total].sort((a, b) => b[1] - a[1] || rank(a[0]) - rank(b[0]))[0]?.[0];
    const city = CITIES.find(c => c.branch === main)?.name;
    if (city) nodes.forEach(n => { n.city = city; });
  }
}

/**
 * Загрузка филиалов + `assignCities`. Город — лишь уровень показа, поэтому сбой запроса (например,
 * нет прав у прод-роли) не роняет фильтр: дерево остаётся без городов, ошибка — в лог сервера.
 */
export async function assignCitiesSafe(units: CityTreeNode[], loadCounts: () => Promise<BranchCount[]>): Promise<void> {
  try {
    assignCities(units, await loadCounts());
  } catch (e) {
    console.error('[org-structure] филиалы не загрузились, дерево без городов:', e);
  }
}

/**
 * Верхние узлы дерева → города по порядку CITIES. `rest` — узлы без города (нет людей или филиал
 * не из списка): их показываем обычными строками после городов, не прячем.
 */
export function groupByCity<T extends { city?: string }>(tree: readonly T[]) {
  return {
    cities: CITIES
      .map(c => ({ name: c.name as string, nodes: tree.filter(n => n.city === c.name) }))
      .filter(g => g.nodes.length > 0),
    rest: tree.filter(n => !CITIES.some(c => c.name === n.city)),
  };
}

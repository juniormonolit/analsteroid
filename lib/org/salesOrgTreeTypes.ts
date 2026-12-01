// Узел дерева оргструктуры до менеджеров (отдел → подотделы → менеджеры). Клиент-безопасный тип.
export interface OrgTreeNode {
  id: string; bitrixId: string; name: string; children: OrgTreeNode[];
  managers: { bitrixId: number; name: string }[];
}

import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { superadminError } from '@/lib/auth/perms';
import { buildSalesOrgTree } from '@/lib/org/salesOrgTree';

// Дерево оргструктуры ДО менеджеров для аудитории сценария (владелец 09.09: «пикер
// такой же, как в отчётах, но чтобы раскрывался вплоть до менеджеров»). Отделы —
// sa.departments (как /api/catalog/org-structure), менеджеры — sa.org_resolved_hierarchy
// по department_id, только менеджерские аккаунты (bitrix_login manager*, то же правило,
// что accountType='managers' в отчёте «По менеджерам» и в движке сценариев). Отделы без
// менеджеров в поддереве вырезаются — здесь выбирают людей, а не структуру. Показываем
// ТОЛЬКО поддерево «Отдел продаж» (владелец 09.09: «мне нужен ТОЛЬКО отдел продаж») — то же
// правило, что у пикера отделов в отчётах (/api/catalog/org-structure): дирекция,
// квалификация, «без отдела» и прочее не показываются.
export type { OrgTreeNode } from '@/lib/org/salesOrgTreeTypes';

export async function GET() {
  const session = await getSession();
  const err = superadminError(session);
  if (err) return err;
  return NextResponse.json({ tree: await buildSalesOrgTree() });
}

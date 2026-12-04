import { NextRequest, NextResponse } from 'next/server';
import { canManagePersonal, canManageShared } from '@/features/logist-kanban/engine/templates/access';
import { NO_STORE, jsonBody, withScope } from '@/features/logist-kanban/engine/templates/http';
import { createTemplate, listProjects, listTemplates } from '@/features/logist-kanban/engine/templates/repo';
import type { TemplateKind, TemplatesListResponse } from '@/features/logist-kanban/engine/templates/types';
import { parseCreate } from '@/features/logist-kanban/engine/templates/validate';

// Шаблоны ответов логистов (миграция 314, engine/templates/).
// GET ?manage=1 — экран управления (с неактивными и проектами); без него — для окна ответа: активные общие
//     (ограничение проектов: ?groupId= проекта задачи) + свои личные; ?kind=question|result — фильтр вида.
// POST { scope, kind, name, body, groupIds?, active? } — создать.
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return withScope('list', async scope => {
    const sp = req.nextUrl.searchParams;
    const manage = sp.get('manage') === '1';
    const g = Number(sp.get('groupId'));
    const kind = sp.get('kind');
    const [templates, projects] = await Promise.all([
      listTemplates(scope, {
        manage,
        groupId: Number.isInteger(g) && g > 0 ? g : null,
        kind: kind === 'question' || kind === 'result' ? kind as TemplateKind : undefined,
      }),
      manage ? listProjects(scope) : Promise.resolve([]),
    ]);
    const body: TemplatesListResponse = {
      templates, projects, canManageShared: canManageShared(scope), canManagePersonal: canManagePersonal(scope),
    };
    return NextResponse.json(body, { headers: NO_STORE });
  });
}

export async function POST(req: NextRequest) {
  return withScope('create', async (scope, actorId) => {
    const t = await createTemplate(scope, parseCreate(await jsonBody(req)), actorId);
    return NextResponse.json({ template: t }, { status: 201, headers: NO_STORE });
  });
}

import { NextRequest, NextResponse } from 'next/server';
import { NO_STORE, jsonBody, parseId, withScope } from '@/features/logist-kanban/engine/templates/http';
import { deleteTemplate, updateTemplate } from '@/features/logist-kanban/engine/templates/repo';
import { parsePatch } from '@/features/logist-kanban/engine/templates/validate';

// PATCH { kind?, name?, body?, groupIds?, active? } — правка; DELETE — удаление. Права — canEditTemplate (access.ts).
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: Ctx) {
  return withScope('update', async (scope, actorId) => {
    const id = parseId((await params).id);
    const t = await updateTemplate(scope, id, parsePatch(await jsonBody(req)), actorId);
    return NextResponse.json({ template: t }, { headers: NO_STORE });
  });
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  return withScope('delete', async scope => {
    await deleteTemplate(scope, parseId((await params).id));
    return NextResponse.json({ ok: true }, { headers: NO_STORE });
  });
}

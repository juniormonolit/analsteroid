import { NextRequest, NextResponse } from 'next/server';
import { NO_STORE, jsonBody, withScope } from '@/features/logist-kanban/engine/templates/http';
import { reorderTemplates } from '@/features/logist-kanban/engine/templates/repo';
import { parseOrder } from '@/features/logist-kanban/engine/templates/validate';

// PUT { scope: 'shared'|'personal', ids: number[] } — новый порядок шаблонов раздела (сверху вниз).
export const dynamic = 'force-dynamic';

export async function PUT(req: NextRequest) {
  return withScope('order', async (scope, actorId) => {
    const o = parseOrder(await jsonBody(req));
    await reorderTemplates(scope, o.scope, o.ids, actorId);
    return NextResponse.json({ ok: true }, { headers: NO_STORE });
  });
}

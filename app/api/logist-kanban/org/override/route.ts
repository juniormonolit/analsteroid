import { NextResponse } from 'next/server';
import { NO_STORE, withOrgAdmin } from '@/features/logist-kanban/engine/org/http';
import { applyManualEdit, OrgInputError, parseManualEdit } from '@/features/logist-kanban/engine/org/repo';

// POST /api/logist-kanban/org/override { kind, subject, object, effect: grant|deny|clear, reason? } → { ok: true }.
// Ручная правка поверх посева (ручное главнее). clear — убрать правку, вернуть как в Битриксе.
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  return withOrgAdmin('override', async s => {
    const body = await req.json().catch(() => { throw new OrgInputError('Тело запроса — JSON'); });
    await applyManualEdit(parseManualEdit(body), s.login);
    return NextResponse.json({ ok: true }, { headers: NO_STORE });
  });
}

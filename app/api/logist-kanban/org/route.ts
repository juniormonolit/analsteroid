import { NextResponse } from 'next/server';
import { NO_STORE, withOrgAdmin } from '@/features/logist-kanban/engine/org/http';
import { buildOrgView } from '@/features/logist-kanban/engine/org/view';

// GET /api/logist-kanban/org → OrgResponse: экран «Оргструктура логистики» (руководитель логистики / админ).
export const dynamic = 'force-dynamic';

export async function GET() {
  return withOrgAdmin('view', async () => NextResponse.json(await buildOrgView(), { headers: NO_STORE }));
}

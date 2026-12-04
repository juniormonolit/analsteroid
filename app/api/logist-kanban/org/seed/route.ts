import { NextResponse } from 'next/server';
import { NO_STORE, withOrgAdmin } from '@/features/logist-kanban/engine/org/http';
import { seedLogistOrgFromBitrix } from '@/features/logist-kanban/engine/org/seed';

// POST /api/logist-kanban/org/seed → OrgSeedResponse: «Подтянуть из Битрикса». Битрикс — только чтение;
// пересобираются связи посева, ручные правки не трогаются.
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function POST() {
  return withOrgAdmin('seed', async s => NextResponse.json(await seedLogistOrgFromBitrix(s.login), { headers: NO_STORE }));
}

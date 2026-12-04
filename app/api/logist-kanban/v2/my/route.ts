import { NextRequest, NextResponse } from 'next/server';
import { buildMy } from '@/features/logist-kanban/engine/tasks/board';
import { NO_STORE, withViewer } from '@/features/logist-kanban/engine/tasks/http';

// «Мои запросы» менеджера: все задачи, где он постановщик, открытые + закрытые за ?days=90 → LogistMyResponse.
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const days = Number(req.nextUrl.searchParams.get('days') ?? 90);
  return withViewer('my', async v => NextResponse.json(await buildMy(v, days), { headers: NO_STORE }));
}

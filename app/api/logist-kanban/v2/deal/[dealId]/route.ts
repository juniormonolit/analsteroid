import { NextRequest, NextResponse } from 'next/server';
import { buildDeal } from '@/features/logist-kanban/engine/tasks/board';
import { err, NO_STORE, parseId, withViewer } from '@/features/logist-kanban/engine/tasks/http';

// Задачи-запросы логистам по сделке (вкладка сделки Битрикса, карточки) → LogistDealResponse. Только видимые смотрящему.
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(_req: NextRequest, ctx: { params: Promise<{ dealId: string }> }) {
  const dealId = parseId((await ctx.params).dealId);
  if (!dealId) return err('Некорректная сделка', 400, 'invalid');
  return withViewer('deal', async v => NextResponse.json(await buildDeal(v, dealId), { headers: NO_STORE }));
}

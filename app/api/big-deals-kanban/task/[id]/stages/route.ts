import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { BigActionError } from '@/features/big-deals-kanban/engine/actions';
import { visibleTaskDealId } from '@/features/big-deals-kanban/engine/taskClient';
import { dealStageSteps } from '@/features/big-deals-kanban/engine/stageHistory';

// История стадий сделки задачи (Осипов 24.11: «дату изменения этапа сделки, и при нажатии чтоб красиво открывалась
// история по стадиям с датами»). Битрикс crm.stagehistory.list — только чтение; доступ — как к самой задаче.
export const dynamic = 'force-dynamic';

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await getSession().catch(() => null);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const dealId = await visibleTaskDealId(session, Number((await ctx.params).id));
    if (!dealId) return NextResponse.json({ steps: [] });
    return NextResponse.json({ steps: await dealStageSteps(dealId) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    if (e instanceof BigActionError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error('[big-deals stages]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Битрикс не отдал историю стадий' }, { status: 502 });
  }
}

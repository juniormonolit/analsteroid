import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { BigActionError } from '@/features/big-deals-kanban/engine/actions';
import { taskDealStageOptions, visibleTaskDealId } from '@/features/big-deals-kanban/engine/taskClient';
import { dealStageSteps } from '@/features/big-deals-kanban/engine/stageHistory';

// История стадий сделки задачи (Осипов 24.11: «дату изменения этапа сделки, и при нажатии чтоб красиво открывалась
// история по стадиям с датами»). Битрикс crm.stagehistory.list — только чтение; доступ — как к самой задаче.
// change — стадии воронки для смены стадии из окна (Попов 07.12), сама смена — действие deal_stage.
export const dynamic = 'force-dynamic';

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await getSession().catch(() => null);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    // Заодно — выбор новой стадии (Попов 07.12): стадии воронки и можно ли менять этому пользователю.
    // Стадии воронки не отдались (Битрикс) — история всё равно нужна: выбор просто не покажем.
    const taskId = Number((await ctx.params).id);
    const change = await taskDealStageOptions(session, taskId).catch(e => {
      if (e instanceof BigActionError) throw e;
      console.warn('[big-deals stages] выбор стадии:', e instanceof Error ? e.message : e);
      return undefined;
    });
    const dealId = change === undefined ? await visibleTaskDealId(session, taskId) : change?.dealId ?? 0;
    if (!dealId) return NextResponse.json({ steps: [], change: null });
    return NextResponse.json({ steps: await dealStageSteps(dealId), change: change ?? null }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    if (e instanceof BigActionError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error('[big-deals stages]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Битрикс не отдал историю стадий' }, { status: 502 });
  }
}

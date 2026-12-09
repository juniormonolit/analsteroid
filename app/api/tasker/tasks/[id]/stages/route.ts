// Задачник: история стадий сделки задачи (владелец 09.12: менеджер продал, а в окне — стадия при постановке «Созвонился
// и озвучил цены»; «сделай или чтобы статус менялся или показывал историю изменения»). Тот же источник, что у больших и
// повторки — Битрикс crm.stagehistory.list (только чтение, dealStageSteps). Доступ — как к самой задаче (canTouchTask
// через dealTaskForViewer, как соседние /deal и /calls); id сделки — из задачи, не из запроса.
import { NextResponse } from 'next/server';
import { taskerAuth, intParam } from '@/features/tasker/engine/http';
import { errorResponse } from '@/features/tasker/engine/config';
import { dealTaskForViewer } from '@/features/tasker/engine/dealWindow';
import { dealStageSteps } from '@/features/big-deals-kanban/engine/stageHistory';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await taskerAuth();
  if (auth instanceof Response) return auth;
  const id = intParam((await params).id);
  if (!id) return NextResponse.json({ error: 'Некорректный id' }, { status: 400 });
  try {
    const { dealId } = await dealTaskForViewer(auth.session, auth.scope, id);
    const steps = await dealStageSteps(dealId).catch(e => {
      console.error('[tasker stages] crm.stagehistory.list:', e instanceof Error ? e.message : e);
      return null;
    });
    if (!steps) return NextResponse.json({ error: 'Битрикс не отдал историю стадий' }, { status: 502 });
    return NextResponse.json({ steps }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}

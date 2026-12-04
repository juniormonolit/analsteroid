import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { repeatTaskForViewer, TaskWindowError } from '@/features/repeat-kanban/engine/taskWindow';
import { dealStageSteps } from '@/features/big-deals-kanban/engine/stageHistory';

// История стадий сделки задачи повторки — чип стадии в шапке окна (как у больших). Доступ — как к задаче.
export const dynamic = 'force-dynamic';

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await getSession().catch(() => null);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const a = await repeatTaskForViewer(session, Number((await ctx.params).id));
    if (!a.dealId) return NextResponse.json({ steps: [] });
    return NextResponse.json({ steps: await dealStageSteps(a.dealId) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    if (e instanceof TaskWindowError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error('[repeat stages]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Битрикс не отдал историю стадий' }, { status: 502 });
  }
}

// Задача доски ПП/БЧ по сделке — для окна поверх отчёта из отметки в строке сделки (engine/boardTask.ts). Только чтение.
// Право action.tasker.assign (как у отметок), сделка задачи — в зоне смотрящего.
import { NextResponse } from 'next/server';
import { taskerAuth } from '@/features/tasker/engine/http';
import { BoardTaskError, boardTaskView } from '@/features/tasker/engine/boardTask';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await taskerAuth('action.tasker.assign');
  if (auth instanceof Response) return auth;
  try {
    const view = await boardTaskView(auth.scope, auth.session.bitrixUserId ?? null, Number((await ctx.params).id));
    return NextResponse.json(view, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    if (e instanceof BoardTaskError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error('[tasker board-task]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Не удалось загрузить задачу' }, { status: 500 });
  }
}

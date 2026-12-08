// Задачник: вкладка «Звонки» окна задачи по сделке — все звонки заказчика сделки с текстами (тот же CallsTab, что у
// больших и повторки). Доступ — как к самой задаче (canTouchTask), заказчик — из сделки задачи (engine/dealWindow.ts).
// va.calls: окно задачи показывает и звонки с метками not_cached / not_owner (includeFlagged) — исключение из правила
// #10823 по решению владельца 07.12 для ОКОН ЗАДАЧ (CLAUDE.md, «Звонки: va.calls»); окно Задачника — такое же окно задачи.
import { NextResponse } from 'next/server';
import { taskerAuth, intParam } from '@/features/tasker/engine/http';
import { errorResponse } from '@/features/tasker/engine/config';
import { dealTaskClientRef } from '@/features/tasker/engine/dealWindow';
import { listClientCalls } from '@/features/ai-analysis/engine/collect';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await taskerAuth();
  if (auth instanceof Response) return auth;
  const id = intParam((await params).id);
  if (!id) return NextResponse.json({ error: 'Некорректный id' }, { status: 400 });
  try {
    const ref = await dealTaskClientRef(auth.session, auth.scope, id);
    if (!ref) return NextResponse.json({ calls: [], noClient: true });
    return NextResponse.json({ calls: await listClientCalls(ref, true, { includeFlagged: true }) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}

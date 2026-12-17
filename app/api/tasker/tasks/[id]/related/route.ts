// Задачник: задача по сделке из вкладок окна задачи (все задачи сделки, как в окне БЧ, 17.12) — описание и переписка.
// GET ?rel=<id задачи Битрикса>. Только чтение; доступ — features/tasker/engine/dealRelated.ts.
import { NextRequest, NextResponse } from 'next/server';
import { taskerAuth, intParam } from '@/features/tasker/engine/http';
import { errorResponse } from '@/features/tasker/engine/config';
import { loadDealRelatedTask } from '@/features/tasker/engine/dealRelated';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await taskerAuth();
  if (auth instanceof Response) return auth;
  const id = intParam((await params).id);
  const rel = intParam(req.nextUrl.searchParams.get('rel') ?? '');
  if (!id || !rel) return NextResponse.json({ error: 'Некорректная задача' }, { status: 400 });
  try {
    return NextResponse.json(await loadDealRelatedTask(auth.session, auth.scope, id, rel), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}

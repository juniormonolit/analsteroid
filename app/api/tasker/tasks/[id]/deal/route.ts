// Задачник: блок «Сделка» окна задачи по сделке (ТЗ 08.12 «единый канбан», этап 2 — тот же DealSection, что у больших):
// свежие поля сделки из Битрикса + «дело на» + заказчик для вкладок «Звонки и ИИ» / «Клиент». Доступ — как к задаче.
import { NextResponse } from 'next/server';
import { taskerAuth, intParam } from '@/features/tasker/engine/http';
import { errorResponse } from '@/features/tasker/engine/config';
import { loadDealWindow } from '@/features/tasker/engine/dealWindow';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await taskerAuth();
  if (auth instanceof Response) return auth;
  const id = intParam((await params).id);
  if (!id) return NextResponse.json({ error: 'Некорректный id' }, { status: 400 });
  try {
    return NextResponse.json(await loadDealWindow(auth.session, auth.scope, id), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}

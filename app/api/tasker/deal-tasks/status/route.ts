// Задачник: отметка «задача уже стоит» для строк сделок (DealsTable — дриллдаун отчёта, карточка заказчика и др.).
// GET ?dealIds=1,2,3 — открытая задача Задачника по каждой сделке + число открытых задач досок ПП/БЧ.
// Право action.tasker.assign (как у кнопки «Поставить задачу»); без права — 403, кнопка остаётся как была.
import { NextRequest, NextResponse } from 'next/server';
import { taskerAuth } from '@/features/tasker/engine/http';
import { errorResponse } from '@/features/tasker/engine/config';
import { dealTaskStatuses, parseDealIds } from '@/features/tasker/engine/dealTaskStatus';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = await taskerAuth('action.tasker.assign');
  if (auth instanceof Response) return auth;
  try {
    return NextResponse.json(await dealTaskStatuses(auth.scope, parseDealIds(req.nextUrl.searchParams.get('dealIds'))));
  } catch (e) {
    return errorResponse(e);
  }
}

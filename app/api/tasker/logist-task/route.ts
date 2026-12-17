// «Задача руководителю логистики» из окна задачи БЧ / повторки (17.12): POST — поставить задачу логисту по сделке
// в Задачник (features/tasker/engine/logistTask.ts). Доступ — как у окна, из которого ставят (проверяет движок).
import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { errorResponse } from '@/features/tasker/engine/config';
import { createLogistTask } from '@/features/tasker/engine/logistTask';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    return NextResponse.json(await createLogistTask(session, await req.json().catch(() => null)), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}

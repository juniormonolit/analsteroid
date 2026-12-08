// Задачник: смена статуса (перетаскивание по доске → Битрикс) и перенос слота/срока.
import { NextRequest, NextResponse } from 'next/server';
import { taskerAuth, intParam } from '@/features/tasker/engine/http';
import { patchTask } from '@/features/tasker/engine/patch';
import { markTaskSeen } from '@/features/tasker/engine/board';
import { errorResponse } from '@/features/tasker/engine/config';
import type { TaskerPatchResponse } from '@/features/tasker/types';
import { logTaskerPatched } from '@/lib/activity/services';

export const dynamic = 'force-dynamic';

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await taskerAuth();
  if (auth instanceof Response) return auth;
  const id = intParam((await params).id);
  if (!id) return NextResponse.json({ error: 'Некорректный id', code: 'bad_request' }, { status: 400 });
  try {
    const body = await req.json().catch(() => null);
    const { task, warning } = await patchTask(auth.session, auth.scope, id, body);
    void logTaskerPatched(auth.session, task, body);
    // Своё действие — не «новое» для себя: отметить задачу просмотренной (как action-роут больших → markSeen).
    void markTaskSeen(String(auth.session.id), id).catch(() => {});
    const out: TaskerPatchResponse = { task, warning };
    return NextResponse.json(out);
  } catch (e) {
    return errorResponse(e);
  }
}

// История переносов срока задачи Задачника (собрание 03.12 п.3): кто, когда, с какой даты на какую.
// Журнал tasker_deadline_changes + свежая история задачи Битрикса (переносы прямо в Битриксе — с автором).
import { NextRequest, NextResponse } from 'next/server';
import { taskerAuth, intParam } from '@/features/tasker/engine/http';
import { errorResponse, TaskerError } from '@/features/tasker/engine/config';
import { getTaskRow } from '@/features/tasker/engine/repo';
import { canTouchTask } from '@/features/tasker/engine/patch';
import { deadlineHistory } from '@/features/tasker/engine/deadlines';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, c: Ctx) {
  const auth = await taskerAuth();
  if (auth instanceof Response) return auth;
  const id = intParam((await c.params).id);
  if (!id) return NextResponse.json({ error: 'Некорректный id', code: 'bad_request' }, { status: 400 });
  try {
    const row = await getTaskRow(id);
    if (!row || !canTouchTask(auth.session, auth.scope, row)) throw new TaskerError('Задача не найдена', 'forbidden', 404);
    const changes = await deadlineHistory(id, row.bitrix_task_id ? Number(row.bitrix_task_id) : null);
    return NextResponse.json({ changes });
  } catch (e) {
    return errorResponse(e);
  }
}

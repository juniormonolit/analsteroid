// Задачник → «Опросы собраний»: правка шаблона целиком или архив/возврат ({ active }). Админы+.
import { NextRequest, NextResponse } from 'next/server';
import { taskerAuth, intParam } from '@/features/tasker/engine/http';
import { errorResponse, TaskerError } from '@/features/tasker/engine/config';
import { updatePollTemplate } from '@/features/tasker/meetings/polls/store';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const auth = await taskerAuth();
  if (auth instanceof Response) return auth;
  try {
    const id = intParam((await ctx.params).id);
    if (!id) throw new TaskerError('Некорректный id');
    await updatePollTemplate(auth.session, id, await req.json().catch(() => null));
    return NextResponse.json({ ok: true });
  } catch (e) { return errorResponse(e); }
}

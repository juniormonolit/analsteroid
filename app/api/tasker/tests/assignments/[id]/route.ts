import { NextRequest, NextResponse } from 'next/server';
import { acceptTestTask, allowRetake, assignmentAnswers, cancelAssignment } from '@/features/tasker/tests/engine';
import type { AssignmentAnswersResponse } from '@/features/tasker/tests/types';
import { NO_STORE, badId, parseId, withTestActor } from '../../_shared';

// GET — ответы менеджера по попыткам + задача Битрикса (тренер / РОП своему).
// POST { action: 'retake', dueDays? } — разрешить пересдачу (тренер); { action: 'accept_task' } — принять задачу «Пройти тест»
// от имени нажавшего (права — как на просмотр). DELETE — снять назначение (тренер / РОП своему).
export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Ctx) {
  const id = parseId((await ctx.params).id);
  if (!id) return badId();
  return withTestActor('answers', async actor =>
    NextResponse.json((await assignmentAnswers(actor, id)) satisfies AssignmentAnswersResponse, { headers: NO_STORE }));
}

export async function POST(req: NextRequest, ctx: Ctx) {
  const id = parseId((await ctx.params).id);
  if (!id) return badId();
  return withTestActor('retake', async actor => {
    const b = (await req.json().catch(() => null)) as { action?: string; dueDays?: unknown } | null;
    if (b?.action === 'accept_task') return NextResponse.json((await acceptTestTask(actor, id)) satisfies AssignmentAnswersResponse);
    if (b?.action !== 'retake') return NextResponse.json({ error: 'Неизвестное действие' }, { status: 400 });
    await allowRetake(actor, id, b.dueDays);
    return NextResponse.json({ ok: true });
  });
}

export async function DELETE(_req: NextRequest, ctx: Ctx) {
  const id = parseId((await ctx.params).id);
  if (!id) return badId();
  return withTestActor('cancel', async actor => { await cancelAssignment(actor, id); return NextResponse.json({ ok: true }); });
}

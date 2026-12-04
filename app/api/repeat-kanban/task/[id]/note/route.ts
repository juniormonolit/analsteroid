import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { repeatTaskForViewer, TaskWindowError } from '@/features/repeat-kanban/engine/taskWindow';
import { NOTE_MAX, saveNote } from '@/features/big-deals-kanban/engine/taskNotes';

// Комментарий к карточке задачи повторки (как «Комментарий» у больших, Осипов 25.11) — та же таблица big_task_notes
// по id задачи Битрикса. В Битрикс не уходит. Пишет РОП исполнителя (canManage окна задачи).
export const dynamic = 'force-dynamic';

export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await getSession().catch(() => null);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await req.json().catch(() => null) as { text?: unknown } | null;
  if (!body || typeof body.text !== 'string') return NextResponse.json({ error: 'Некорректный запрос' }, { status: 400 });
  if (body.text.length > NOTE_MAX) return NextResponse.json({ error: `Комментарий длиннее ${NOTE_MAX} символов` }, { status: 400 });
  try {
    const taskId = Number((await ctx.params).id);
    const a = await repeatTaskForViewer(session, taskId);
    if (!a.canManage) return NextResponse.json({ error: 'Комментарий к карточке пишет РОП менеджера' }, { status: 403 });
    const note = await saveNote(taskId, body.text, { id: a.viewerId, name: session.displayName || session.login });
    console.info(`[repeat note] ${session.login} task=${taskId} ${note ? `${note.text.length} симв.` : 'удалён'}`);
    return NextResponse.json({ note });
  } catch (e) {
    if (e instanceof TaskWindowError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error('[repeat note]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Не удалось сохранить комментарий — повторите' }, { status: 500 });
  }
}

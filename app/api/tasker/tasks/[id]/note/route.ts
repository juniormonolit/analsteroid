// Задачник: заметка к карточке (ТЗ 08.12 «единый канбан», этап 2; как комментарий к карточке больших, Осипов 25.11).
// PUT { text } — сохранить, пустой текст — удалить. Пишет тот, кто ставит задачи (action.tasker.assign), и только по
// задаче, которую видит (canTouchTask). Читается вместе со списком задач (engine/board.ts), отдельного GET нет.
import { NextRequest, NextResponse } from 'next/server';
import { permError } from '@/lib/auth/perms';
import { taskerAuth, intParam } from '@/features/tasker/engine/http';
import { errorResponse } from '@/features/tasker/engine/config';
import { getTaskRow } from '@/features/tasker/engine/repo';
import { canTouchTask } from '@/features/tasker/engine/patch';
import { NOTE_MAX, saveTaskNote } from '@/features/tasker/engine/board';

export const dynamic = 'force-dynamic';

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await taskerAuth();
  if (auth instanceof Response) return auth;
  const denied = permError(auth.session, 'action.tasker.assign');
  if (denied) return NextResponse.json({ error: 'Заметку к карточке пишет тот, кто ставит задачи' }, { status: 403 });
  const id = intParam((await params).id);
  if (!id) return NextResponse.json({ error: 'Некорректный id' }, { status: 400 });
  const body = await req.json().catch(() => null) as { text?: unknown } | null;
  if (!body || typeof body.text !== 'string') return NextResponse.json({ error: 'Некорректный запрос' }, { status: 400 });
  if (body.text.length > NOTE_MAX) return NextResponse.json({ error: `Заметка длиннее ${NOTE_MAX} символов` }, { status: 400 });
  try {
    const row = await getTaskRow(id);
    if (!row || !canTouchTask(auth.session, auth.scope, row)) return NextResponse.json({ error: 'Задача не найдена' }, { status: 404 });
    const note = await saveTaskNote(id, body.text, { id: auth.session.id, name: auth.session.displayName ?? auth.session.login });
    console.info(`[tasker note] ${auth.session.login} task=${id} ${note ? `${note.text.length} симв.` : 'удалена'}`);
    return NextResponse.json({ note });
  } catch (e) {
    if ((e as { code?: string })?.code === '42P01') return NextResponse.json({ error: 'Заметки ещё не включены: не применена миграция 323' }, { status: 503 });
    return errorResponse(e);
  }
}

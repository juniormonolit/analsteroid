import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { hasPerm } from '@/lib/auth/perms';
import { isBoard, MarksInputError, parseMarksPost, type MarksResponse } from '@/features/kanban-marks/engine/core';
import { applyMarkDb, listMarks } from '@/features/kanban-marks/engine/repo';

// «Недавние» и «Избранное» окон задач — канбаны больших чеков (board=big) и повторных (board=repeat), 16.12.
// GET ?board=big → MarksResponse (только свои записи); POST { board, taskId, op: open|fav|unfav, title }.
// Право — section.repeat_kanban (им гейтятся обе доски). Хранится только id задачи и заголовок, который пользователь
// сам видел в окне; строку с суммой и колонкой доска собирает из СВОИХ загруженных карточек — чужую зону не покажет.
export const dynamic = 'force-dynamic';
const NO_STORE = { 'Cache-Control': 'no-store' };
const EMPTY: MarksResponse = { favorites: [], recent: [] };
const noTable = (e: unknown) => (e as { code?: string })?.code === '42P01';

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasPerm(session, 'section.repeat_kanban')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const board = req.nextUrl.searchParams.get('board');
  if (!isBoard(board)) return NextResponse.json({ error: 'Неизвестная доска' }, { status: 400 });
  try {
    return NextResponse.json(await listMarks(session.id, board), { headers: NO_STORE });
  } catch (e) {
    if (noTable(e)) return NextResponse.json(EMPTY, { headers: NO_STORE });
    console.error('[kanban-marks] GET', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Не удалось прочитать недавние' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasPerm(session, 'section.repeat_kanban')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  try {
    const p = parseMarksPost(await req.json().catch(() => null));
    await applyMarkDb(session.id, p);
    return NextResponse.json({ ok: true }, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof MarksInputError) return NextResponse.json({ error: e.message }, { status: 400 });
    if (noTable(e)) return NextResponse.json({ ok: false, error: 'Избранное ещё не включено (нет миграции 329)' }, { status: 503 });
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.startsWith('В избранном уже')) return NextResponse.json({ error: msg }, { status: 409 });
    console.error('[kanban-marks] POST', msg);
    return NextResponse.json({ error: 'Не удалось сохранить' }, { status: 500 });
  }
}

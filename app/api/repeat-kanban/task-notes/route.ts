import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { hasPerm } from '@/lib/auth/perms';
import { fetchTaskChat, fetchTaskNotes } from '@/features/repeat-kanban/engine/taskNotes';
import { updateImMessageAsAuthor } from '@/lib/bitrix/editAsAuthor';
import { notesOf } from '@/features/big-deals-kanban/engine/taskNotes';

// Последние комментарии по задачам видимых карточек канбана повторных (taskNotes.ts).
// Отдельно от доски: идёт в Битрикс, доска не должна его ждать. Только задачи проекта
// «Повторные продажи» — чужие задачи по id отсюда не прочитать.
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasPerm(session, 'section.repeat_kanban')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  // ?chat=<taskId> — вся переписка задачи для окна приёмки (13.11).
  const chat = Number(req.nextUrl.searchParams.get('chat'));
  if (Number.isInteger(chat) && chat > 0) {
    try {
      const r = await fetchTaskChat(chat);
      return r ? NextResponse.json({ ...r, me: session.bitrixUserId ? String(session.bitrixUserId) : null }, { headers: { 'Cache-Control': 'no-store' } }) : NextResponse.json({ error: 'Задача не из проекта «Повторные продажи»' }, { status: 404 });
    } catch (e) {
      console.error('[repeat-kanban task-chat]', e instanceof Error ? e.message : e);
      return NextResponse.json({ error: 'Битрикс не отдал переписку задачи' }, { status: 502 });
    }
  }
  const ids = (req.nextUrl.searchParams.get('ids') ?? '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, 400);
  // &cardNotes=1 — «Комментарий» РОПа к карточке задачи (окно задачи, как у больших; big_task_notes) — только БД, быстро.
  if (req.nextUrl.searchParams.get('cardNotes') === '1') {
    const m = await notesOf(ids).catch(() => new Map());
    return NextResponse.json({ cardNotes: Object.fromEntries(m) }, { headers: { 'Cache-Control': 'no-store' } });
  }
  try {
    const notes = await fetchTaskNotes(ids);
    return NextResponse.json({ notes: Object.fromEntries(notes) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('[repeat-kanban task-notes]', e instanceof Error ? e.message : e);
    return NextResponse.json({ notes: {} });
  }
}

// PATCH { taskId, messageId, text } — правка своего сообщения в чате задачи (владелец 03.12: «редактирование везде,
// где есть отправка»). Только задачи проекта «Повторные продажи», только свои — от имени автора его токеном.
export async function PATCH(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasPerm(session, 'section.repeat_kanban')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const b = await req.json().catch(() => ({})) as { taskId?: unknown; messageId?: unknown; text?: unknown };
  const taskId = Number(b.taskId), messageId = Number(b.messageId);
  const text = typeof b.text === 'string' ? b.text.trim().slice(0, 6000) : '';
  if (!Number.isInteger(taskId) || taskId <= 0 || !Number.isInteger(messageId) || messageId <= 0) return NextResponse.json({ error: 'Некорректное сообщение' }, { status: 400 });
  if (!text) return NextResponse.json({ error: 'Пустое сообщение — удалить его можно в Битриксе' }, { status: 400 });
  const me = session.bitrixUserId ? String(session.bitrixUserId) : null;
  if (!me) return NextResponse.json({ error: 'Аккаунт не привязан к Битриксу — править сообщения нельзя' }, { status: 403 });
  let chat: Awaited<ReturnType<typeof fetchTaskChat>>;
  try {
    chat = await fetchTaskChat(taskId);
  } catch {
    return NextResponse.json({ error: 'Битрикс не отдал переписку задачи — попробуйте позже' }, { status: 502 });
  }
  if (!chat) return NextResponse.json({ error: 'Задача не из проекта «Повторные продажи»' }, { status: 404 });
  const msg = chat.messages.find(m => m.id === messageId);
  if (!msg) return NextResponse.json({ error: 'Сообщение не найдено в чате задачи' }, { status: 404 });
  if (msg.authorId !== me) return NextResponse.json({ error: 'Редактировать можно только свои сообщения' }, { status: 403 });
  const r = await updateImMessageAsAuthor(me, messageId, text);
  return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.message }, { status: r.status });
}

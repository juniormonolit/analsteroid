import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { relatedForViewer, repeatTaskForViewer, TaskWindowError } from '@/features/repeat-kanban/engine/taskWindow';
import { fetchChat } from '@/features/big-deals-kanban/engine/taskDetails';
import { diskFile, streamDiskFile } from '@/features/big-deals-kanban/engine/files';

// Файл из чата задачи повторки через сервер приложения (ТЗ 03.12, п. 10: «открытие файлов чата — как в больших»;
// прямые ссылки давали «недостаточно прав»). Доступ — как к задаче; файл должен лежать в сообщениях её чата.
export const dynamic = 'force-dynamic';

export async function GET(req: Request, ctx: { params: Promise<{ id: string; fileId: string }> }) {
  const session = await getSession().catch(() => null);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id, fileId } = await ctx.params;
  if (!/^\d{1,12}$/.test(fileId)) return NextResponse.json({ error: 'Некорректная ссылка на файл' }, { status: 400 });
  try {
    // ?rel= — файл из чата связанной задачи по той же сделке (вкладки задач над чатом).
    const relId = Number(new URL(req.url).searchParams.get('rel'));
    const a = await repeatTaskForViewer(session, Number(id));
    const chat = relId ? (await relatedForViewer(session, Number(id), relId)).chat ?? [] : a.chatId ? await fetchChat(a.chatId) : [];
    const known = chat.find(m => m.files?.some(f => f.id === fileId))?.files?.find(f => f.id === fileId);
    if (!known) return NextResponse.json({ error: 'Файла нет в переписке этой задачи (или он старше последних 50 сообщений)' }, { status: 404 });
    const f = await diskFile(fileId, a.viewerId);
    const res = f?.DOWNLOAD_URL ? await streamDiskFile(f.DOWNLOAD_URL, String(f.NAME ?? `file-${fileId}`)) : null;
    if (res) return res;
    const portal = new URL(known.url ?? 'about:blank');
    if (portal.protocol !== 'https:') return NextResponse.json({ error: 'Битрикс не дал доступа к файлу' }, { status: 403 });
    return NextResponse.redirect(portal.toString(), 302);
  } catch (e) {
    if (e instanceof TaskWindowError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error('[repeat task file]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Битрикс не отдал файл — попробуйте ещё раз' }, { status: 502 });
  }
}

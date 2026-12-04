import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { relatedForViewer, TaskWindowError } from '@/features/repeat-kanban/engine/taskWindow';
import { fillFileNames } from '@/features/big-deals-kanban/engine/files';

// Чат и описание другой задачи клиента задачи повторки (логист, снабжение, прошлые задачи повторки) — вкладки задач
// над чатом, как у больших. Чтение; ответ — action related_comment. Доступ: задача повторки видна смотрящему И
// связанная привязана к контакту/компании/сделке того же клиента — произвольную задачу по id отсюда не прочитать.
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const session = await getSession().catch(() => null);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const r = await relatedForViewer(session, Number((await ctx.params).id), Number(req.nextUrl.searchParams.get('rel')));
    await fillFileNames(r.chat, r.viewerId).catch(() => {});
    return NextResponse.json({ chat: r.chat, description: r.description, descriptionBb: r.descriptionBb }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    if (e instanceof TaskWindowError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error('[repeat related]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Битрикс не отдал задачу' }, { status: 502 });
  }
}

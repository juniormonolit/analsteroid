import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { hasPerm } from '@/lib/auth/perms';
import { bigActor } from '@/features/big-deals-kanban/engine/actor';
import { BigActionError, fetchBigTask, taskPeople } from '@/features/big-deals-kanban/engine/actions';
import { canSeeTask } from '@/features/big-deals-kanban/engine/visibility';
import { fetchChat, type BxTaskFull } from '@/features/big-deals-kanban/engine/taskDetails';
import { BIG_DEALS_GROUP_IDS } from '@/features/big-deals-kanban/engine/config';
import { diskFile, streamDiskFile } from '@/features/big-deals-kanban/engine/files';

// Файл из чата задачи канбана больших чеков через сервер приложения (собрание 30.11: «файл не открывается —
// недостаточно прав»; engine/files.ts). ?rel=<id> — файл из чата связанной задачи (логист, снабжение) по той же сделке.
// Доступ — как к самой карточке; файл должен лежать в сообщениях этого чата (произвольный файл Диска по id не отдаём).
// Открыть не удалось ни от имени смотрящего, ни вебхуком — редирект в Битрикс: там решают права самого смотрящего.
export const dynamic = 'force-dynamic';

const dealsOf = (t: BxTaskFull) => new Set((t.ufCrmTask ?? []).map(x => /^D_(\d+)$/.exec(String(x))?.[1]).filter(Boolean) as string[]);

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string; fileId: string }> }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasPerm(session, 'section.repeat_kanban')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const { id, fileId } = await ctx.params;
  const taskId = Number(id);
  const relRaw = req.nextUrl.searchParams.get('rel');
  const relId = relRaw ? Number(relRaw) : null;
  if (!Number.isInteger(taskId) || taskId <= 0 || !/^\d{1,12}$/.test(fileId) || (relId !== null && (!Number.isInteger(relId) || relId <= 0))) {
    return NextResponse.json({ error: 'Некорректная ссылка на файл' }, { status: 400 });
  }
  try {
    const t = await fetchBigTask<BxTaskFull>(taskId, ['CHAT_ID']);
    if (!t) return NextResponse.json({ error: 'Задача не найдена в Битриксе' }, { status: 404 });
    if (!BIG_DEALS_GROUP_IDS.includes(Number(t.groupId))) return NextResponse.json({ error: 'Задача не из проектов больших сделок' }, { status: 403 });
    const actor = await bigActor(session);
    if (!canSeeTask(await taskPeople(t), actor)) return NextResponse.json({ error: 'Задача не в вашей зоне' }, { status: 403 });
    let source: BxTaskFull = t;
    if (relId) {
      const rel = await fetchBigTask<BxTaskFull>(relId, ['CHAT_ID']);
      if (!rel) return NextResponse.json({ error: 'Задача не найдена в Битриксе' }, { status: 404 });
      const mine = dealsOf(t);
      if (![...dealsOf(rel)].some(d => mine.has(d))) return NextResponse.json({ error: 'Задача не по этой сделке' }, { status: 403 });
      source = rel;
    }
    const chat = source.chatId ? await fetchChat(Number(source.chatId)) : [];
    const known = chat.find(m => m.files?.some(f => f.id === fileId));
    if (!known) return NextResponse.json({ error: 'Файла нет в переписке этой задачи (или он старше последних 50 сообщений)' }, { status: 404 });
    const f = await diskFile(fileId, actor.userId, 8000, [known.authorId]);
    const res = f?.DOWNLOAD_URL ? await streamDiskFile(f.DOWNLOAD_URL, String(f.NAME ?? `file-${fileId}`)) : null;
    if (res) return res;
    console.info(`[big-deals file] ${session.login} task=${source.id} file=${fileId}: нет доступа ни у смотрящего, ни у вебхука — в Битрикс`);
    const portal = new URL(chat.find(m => m.files?.some(x => x.id === fileId))?.files?.find(x => x.id === fileId)?.url ?? 'about:blank');
    if (portal.protocol !== 'https:') return NextResponse.json({ error: 'Битрикс не дал доступа к файлу' }, { status: 403 });
    return NextResponse.redirect(portal.toString(), 302);
  } catch (e) {
    if (e instanceof BigActionError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error('[big-deals file]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Битрикс не отдал файл — попробуйте ещё раз' }, { status: 502 });
  }
}

import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { hasPerm } from '@/lib/auth/perms';
import { attachmentFile } from '@/features/repeat-kanban/engine/attachments';
import { streamDiskFile, uploadSigOk } from '@/features/big-deals-kanban/engine/files';

// Вложение, загруженное из Монолитики (папка «Монолитика — вложения задач» на Диске пользователя вебхука,
// repeat-kanban/engine/attachments.ts). Ссылка на него уходит в чат задачи, когда Битрикс не принял сам файл в чат
// (im.disk.file.commit — вебхук не участник чата): так файл всё равно доходит до менеджера. Только файлы этой папки
// и только по подписанной ссылке (engine/files.ts uploadLink) — id подряд, перебором чужое не скачать.
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, ctx: { params: Promise<{ diskId: string }> }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasPerm(session, 'section.repeat_kanban')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const diskId = Number((await ctx.params).diskId);
  if (!Number.isInteger(diskId) || diskId <= 0 || !uploadSigOk(diskId, req.nextUrl.searchParams.get('s'))) {
    return NextResponse.json({ error: 'Ссылка на файл неверная или устарела' }, { status: 403 });
  }
  try {
    const f = await attachmentFile(diskId);
    if (!f) return NextResponse.json({ error: 'Файл не найден' }, { status: 404 });
    return (await streamDiskFile(f.downloadUrl, f.name)) ?? NextResponse.json({ error: 'Битрикс не отдал файл — попробуйте ещё раз' }, { status: 502 });
  } catch (e) {
    console.error('[big-deals upload file]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Битрикс не отдал файл — попробуйте ещё раз' }, { status: 502 });
  }
}

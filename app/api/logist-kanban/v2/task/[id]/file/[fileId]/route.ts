import { NextRequest, NextResponse } from 'next/server';
import { fetchChat } from '@/features/big-deals-kanban/engine/taskDetails';
import { diskFile, streamDiskFile } from '@/features/big-deals-kanban/engine/files';
import { loadVisibleTask } from '@/features/logist-kanban/engine/tasks/details';
import { err, parseId, withViewer } from '@/features/logist-kanban/engine/tasks/http';

// Файл из чата задачи-запроса через сервер приложения (как в больших, engine/files.ts): доступ — как к карточке,
// файл должен лежать в последних сообщениях чата этой задачи. Открыть не вышло — редирект в Битрикс.
export const dynamic = 'force-dynamic';

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string; fileId: string }> }) {
  const { id, fileId } = await ctx.params;
  const taskId = parseId(id);
  if (!taskId || !/^\d{1,12}$/.test(fileId)) return err('Некорректная ссылка на файл', 400, 'invalid');
  return withViewer('file', async v => {
    const { raw } = await loadVisibleTask(taskId, v);
    const chat = raw.chatId ? await fetchChat(Number(raw.chatId)) : [];
    const hit = chat.flatMap(m => m.files ?? []).find(f => f.id === fileId);
    if (!hit) return err('Файла нет в переписке этой задачи (или он старше последних 50 сообщений)', 404, 'not_found');
    const f = await diskFile(fileId, v.scope.me, 8000, [chat.find(m => m.files?.some(x => x.id === fileId))?.authorId]);
    const res = f?.DOWNLOAD_URL ? await streamDiskFile(f.DOWNLOAD_URL, String(f.NAME ?? `file-${fileId}`)) : null;
    if (res) return res;
    const portal = new URL(hit.url ?? 'about:blank');
    if (portal.protocol !== 'https:') return err('Битрикс не дал доступа к файлу', 403, 'forbidden');
    return NextResponse.redirect(portal.toString(), 302);
  });
}

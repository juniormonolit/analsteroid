import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { ATTACH_MAX_BYTES, ATTACH_MAX_COUNT, uploadAttachment } from '@/features/repeat-kanban/engine/attachments';

// Файлы к сообщению/ответу задачи-запроса: multipart `files` → Диск Битрикса → одноразовые токены (30 мин),
// которые клиент передаёт в POST /v2/task/{id}/action ({ attachments }). Как repeat-kanban/attachments, без гейта раздела:
// пишут и логисты, и менеджеры; куда файл уйдёт, решает действие (видимость задачи).
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const form = await req.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: `Файл не дошёл до сервера целиком — скорее всего, больше ${ATTACH_MAX_BYTES / 1024 / 1024} МБ.` }, { status: 413 });
  const files = form.getAll('files').filter((f): f is File => typeof f === 'object' && f !== null && 'arrayBuffer' in f);
  if (!files.length) return NextResponse.json({ error: 'Файл не дошёл до сервера — прикрепите его ещё раз' }, { status: 400 });
  if (files.length > ATTACH_MAX_COUNT) return NextResponse.json({ error: `Не больше ${ATTACH_MAX_COUNT} файлов` }, { status: 400 });
  const big = files.find(f => f.size > ATTACH_MAX_BYTES);
  if (big) return NextResponse.json({ error: `Файл больше ${ATTACH_MAX_BYTES / 1024 / 1024} МБ: ${big.name}` }, { status: 400 });
  const out = [];
  for (const f of files) {
    try {
      out.push(await uploadAttachment(session.login, f.name, Buffer.from(await f.arrayBuffer())));
    } catch (e) {
      console.error(`[logist-v2 upload] ${session.login} ${f.size} B:`, e instanceof Error ? e.message : e);
      return NextResponse.json({ error: `Файл «${f.name}» не загрузился в Диск Битрикса — попробуйте ещё раз` }, { status: 502 });
    }
  }
  return NextResponse.json({ files: out });
}

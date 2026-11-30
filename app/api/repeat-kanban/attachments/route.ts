import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { hasPerm } from '@/lib/auth/perms';
import { ATTACH_MAX_BYTES, ATTACH_MAX_COUNT, uploadAttachment } from '@/features/repeat-kanban/engine/attachments';

// Файлы к комментарию задачи (attachments.ts): multipart `files` → Диск Битрикса → одноразовые токены,
// которые клиент тут же передаёт в действие POST /api/repeat-kanban ({ attachments: [...] }).
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasPerm(session, 'section.repeat_kanban')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const form = await req.formData().catch(() => null);
  // Тело больше 10 МБ прокси Next обрезает — formData не разбирается; раньше это было «Нет файлов».
  if (!form) return NextResponse.json({ error: `Файл не дошёл до сервера целиком — скорее всего, больше ${ATTACH_MAX_BYTES / 1024 / 1024} МБ. Сожмите его или отправьте в Битриксе.` }, { status: 413 });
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
      const m = e instanceof Error ? e.message : String(e);
      console.error(`[repeat-kanban attachments] ${session.login} «${f.name}» ${f.size} B:`, m);
      // Понятная причина вместо общего «не удалось» (собрание 30.11).
      const why = /ACCESS_DENIED|access denied|прав/i.test(m) ? 'Битрикс не дал прав на загрузку в Диск'
        : /quota|space|места|limit/i.test(m) ? 'на Диске Битрикса закончилось место'
        : /timeout|aborted|fetch failed|ECONN/i.test(m) ? 'Битрикс не ответил вовремя — попробуйте ещё раз'
        : `Битрикс ответил: ${m.slice(0, 160)}`;
      return NextResponse.json({ error: `Файл «${f.name}» не загрузился: ${why}.` }, { status: 502 });
    }
  }
  return NextResponse.json({ files: out });
}

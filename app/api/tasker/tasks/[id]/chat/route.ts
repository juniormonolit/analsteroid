// Чат задачи Задачника в Битриксе (карточка задачи по сделке, 02.12): GET — лента и результаты,
// POST {text} — сообщение от имени нажавшего, PATCH {messageId, text} — правка своего (токеном автора).
import { NextRequest, NextResponse } from 'next/server';
import { taskerAuth, intParam } from '@/features/tasker/engine/http';
import { errorResponse } from '@/features/tasker/engine/config';
import { editDealChat, postDealChat, readDealChat } from '@/features/tasker/engine/dealChat';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

async function ctx(c: Ctx) {
  const auth = await taskerAuth();
  if (auth instanceof Response) return auth;
  const id = intParam((await c.params).id);
  if (!id) return NextResponse.json({ error: 'Некорректный id', code: 'bad_request' }, { status: 400 });
  return { ...auth, id };
}

export async function GET(_req: NextRequest, c: Ctx) {
  const a = await ctx(c);
  if (a instanceof Response) return a;
  try {
    return NextResponse.json(await readDealChat(a.session, a.scope, a.id));
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: NextRequest, c: Ctx) {
  const a = await ctx(c);
  if (a instanceof Response) return a;
  try {
    await postDealChat(a.session, a.scope, a.id, await req.json().catch(() => null));
    return NextResponse.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function PATCH(req: NextRequest, c: Ctx) {
  const a = await ctx(c);
  if (a instanceof Response) return a;
  try {
    await editDealChat(a.session, a.scope, a.id, await req.json().catch(() => null));
    return NextResponse.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}

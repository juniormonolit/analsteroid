import { NextRequest, NextResponse } from 'next/server';
import { NO_STORE, jsonBody, parseId, withActor } from '@/features/logist-kanban/engine/requests/http';
import { editMessage } from '@/features/logist-kanban/engine/requests/repo';
import { InputError, str } from '@/features/logist-kanban/engine/requests/validate';

// PATCH /api/logist-kanban/request/:id/messages/:messageId  { body } → PostMessageResponse — правка своего сообщения чата.
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string; messageId: string }> };

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const { id, messageId } = await ctx.params;
  return withActor('messages:edit', async a => {
    const b = (await jsonBody(req)) as Record<string, unknown>;
    const body = str(b.body, 8000);
    if (!body) throw new InputError('Пустое сообщение — удалять так нельзя');
    return NextResponse.json(await editMessage(a, parseId(id), parseId(messageId), body), { headers: NO_STORE });
  });
}

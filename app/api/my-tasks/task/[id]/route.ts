// Карточка задачи «Моих задач»: синк + живые описание, чек-лист и чат из Битрикса. Только чтение (действия — MVP-2).
import { NextResponse } from 'next/server';
import { cardView } from '@/features/my-tasks/engine/service';
import { fail, myTasksAuth, noStore } from '../../_shared';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await myTasksAuth();
  if (auth instanceof Response) return auth;
  try {
    return NextResponse.json(await cardView(auth.scope, auth.session.bitrixUserId ?? null, Number((await ctx.params).id)), { headers: noStore });
  } catch (e) { return fail(e, 'card'); }
}

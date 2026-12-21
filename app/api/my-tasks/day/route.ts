// Встречи недели для вида «День» (календарь Битрикса на чтение + события Монолитики). ?person=&week=YYYY-MM-DD (любой день недели).
import { NextResponse } from 'next/server';
import { dayView } from '@/features/my-tasks/engine/service';
import { fail, myTasksAuth, noStore } from '../_shared';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const auth = await myTasksAuth();
  if (auth instanceof Response) return auth;
  try {
    const sp = new URL(req.url).searchParams;
    return NextResponse.json(await dayView(auth.scope, auth.session.bitrixUserId ?? null, sp.get('person'), sp.get('week')), { headers: noStore });
  } catch (e) { return fail(e, 'day'); }
}

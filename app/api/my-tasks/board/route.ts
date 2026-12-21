// Доска и «День» «Моих задач» 2.0 (итерация 1, только чтение). ?person=<bitrixId> — чужая доска на чтение, только в зоне руководителя.
import { NextResponse } from 'next/server';
import { boardView } from '@/features/my-tasks/engine/service';
import { fail, myTasksAuth, noStore } from '../_shared';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const auth = await myTasksAuth();
  if (auth instanceof Response) return auth;
  try {
    const person = new URL(req.url).searchParams.get('person');
    return NextResponse.json(await boardView(auth.scope, auth.session.bitrixUserId ?? null, person), { headers: noStore });
  } catch (e) { return fail(e, 'board'); }
}

// «Отдел» — люди зоны руководителя со светофором «тонет» (MY_TASKS_SPEC.md).
import { NextResponse } from 'next/server';
import { deptView } from '@/features/my-tasks/engine/service';
import { fail, myTasksAuth, noStore } from '../_shared';

export const dynamic = 'force-dynamic';

export async function GET() {
  const auth = await myTasksAuth();
  if (auth instanceof Response) return auth;
  try {
    return NextResponse.json(await deptView(auth.scope, auth.session.bitrixUserId ?? null), { headers: noStore });
  } catch (e) { return fail(e, 'dept'); }
}

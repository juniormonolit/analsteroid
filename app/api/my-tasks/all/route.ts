// «Все» задачи сотрудника с фильтрами: ?person=&q=&roles=responsible,creator&state=open|waiting|closed|all&groups=1,2&overdue=1
import { NextResponse } from 'next/server';
import { allView } from '@/features/my-tasks/engine/service';
import type { AllFilters, MyRole } from '@/features/my-tasks/engine/types';
import { fail, myTasksAuth, noStore } from '../_shared';

export const dynamic = 'force-dynamic';

const ROLES = new Set<MyRole>(['responsible', 'accomplice', 'creator', 'auditor']);
const STATES = new Set(['open', 'waiting', 'closed', 'all']);

export async function GET(req: Request) {
  const auth = await myTasksAuth();
  if (auth instanceof Response) return auth;
  try {
    const sp = new URL(req.url).searchParams;
    const list = (k: string) => (sp.get(k) ?? '').split(',').map(x => x.trim()).filter(Boolean);
    const state = sp.get('state') ?? 'open';
    const f: AllFilters = {
      q: (sp.get('q') ?? '').slice(0, 200),
      roles: list('roles').filter((x): x is MyRole => ROLES.has(x as MyRole)),
      state: (STATES.has(state) ? state : 'open') as AllFilters['state'],
      groupIds: list('groups').map(Number).filter(n => Number.isInteger(n) && n > 0),
      overdueOnly: sp.get('overdue') === '1',
    };
    return NextResponse.json(await allView(auth.scope, auth.session.bitrixUserId ?? null, sp.get('person'), f), { headers: noStore });
  } catch (e) { return fail(e, 'all'); }
}

// Задачник: вкладка «Аналитика» (ТЗ 2026-12-08_unify-kanbans.md, «Решения владельца» п.2) → TaskerAnalyticsResponse.
// GET ?from=YYYY-MM-DD&to=YYYY-MM-DD (дата постановки, МСК; по умолчанию 30 дней, не длиннее года)
//     &rop=<bitrixId>&managers=1,2&topics=<metricId>,…&kind=theory|practice|deal&by=manager|executor
// Права: раздел Задачника + «ставить задачи» (action.tasker.assign — РОПы/руководители, как кнопка «Поставить задачу»;
// клиентский аналог — useCanAssignTasks). Видимость задач — та же, что у доски (repo.visibilitySql).
import { NextRequest, NextResponse } from 'next/server';
import { permError } from '@/lib/auth/perms';
import { taskerAuth } from '@/features/tasker/engine/http';
import { errorResponse } from '@/features/tasker/engine/config';
import { analyticsPeriod, buildTaskerAnalytics } from '@/features/tasker/engine/analytics';
import type { TaskerTaskKind } from '@/features/tasker/types';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const list = (v: string | null) => (v ? v.split(',').map(s => s.trim()).filter(Boolean).slice(0, 500) : []);
const KINDS: TaskerTaskKind[] = ['theory', 'practice', 'deal'];

export async function GET(req: NextRequest) {
  const auth = await taskerAuth();
  if (auth instanceof Response) return auth;
  const denied = permError(auth.session, 'action.tasker.assign');
  if (denied) return denied;
  const sp = req.nextUrl.searchParams;
  const kind = sp.get('kind') as TaskerTaskKind | null;
  try {
    const data = await buildTaskerAnalytics(auth.session, auth.scope, {
      ...analyticsPeriod(sp.get('from'), sp.get('to')),
      ropId: /^\d+$/.test(sp.get('rop') ?? '') ? sp.get('rop') : null,
      managerIds: list(sp.get('managers')).filter(s => /^\d+$/.test(s)),
      topicIds: list(sp.get('topics')),
      kind: kind && KINDS.includes(kind) ? kind : null,
      executorBy: sp.get('by') === 'executor' ? 'executor' : 'manager',
    });
    return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}

// Задачник: «Резюме по менеджеру» (собрание 14.12, п.6, вариант (b)). Руководитель своей зоны / админ;
// сам менеджер и сотрудник без зоны — 403 (в резюме комментарии тренера, их менеджеру не показываем).
import { NextRequest, NextResponse } from 'next/server';
import { canSeeManager } from '@/lib/org/sessionScope';
import { taskerAuth } from '@/features/tasker/engine/http';
import { errorResponse } from '@/features/tasker/engine/config';
import { managerSummary } from '@/features/tasker/engine/managerSummary';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await taskerAuth();
  if (auth instanceof Response) return auth;
  const { id } = await ctx.params;
  if (!/^\d+$/.test(id)) return NextResponse.json({ error: 'Некорректный менеджер' }, { status: 400 });
  const self = auth.session.bitrixUserId && String(auth.session.bitrixUserId) === id;
  if (self || auth.scope.kind === 'self' || !canSeeManager(auth.scope, id)) {
    return NextResponse.json({ error: 'Резюме видят руководители этого менеджера', code: 'forbidden' }, { status: 403 });
  }
  try {
    return NextResponse.json(await managerSummary(auth.session, auth.scope, id), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}

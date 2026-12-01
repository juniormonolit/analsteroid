import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { hasRopStale } from '@/lib/auth/perms';
import { getControlCached } from '@/features/rop-kanban/engine/control';

// «Висяки по РОПам» v2 (контроль циклов): необработанные, брони и доля прозвона, плитки дня, «Озвучил», повторные —
// по всей компании; фильтр по структуре — на клиенте. Доступ — hasRopStale. Один расчёт на всех раз в 3 мин.
export const dynamic = 'force-dynamic';

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasRopStale(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  try {
    return NextResponse.json(await getControlCached(), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('[rop-kanban/control]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Не удалось посчитать' }, { status: 500 });
  }
}

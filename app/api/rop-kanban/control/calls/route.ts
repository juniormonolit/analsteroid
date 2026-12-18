import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { hasRopStale } from '@/lib/auth/perms';
import { callsToday, parseClient } from '@/features/rop-kanban/engine/control';

// Дрилл-даун плиток звонков: звонки сегодня по выбранным менеджерам (?m=1,2,3; пусто — вся компания), ?out=1 — исходящие,
// ?client=chl|ul — только звонки по сделкам ЧЛ / ЮЛ (воронка сделки звонка).
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasRopStale(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const p = new URL(req.url).searchParams;
  const ids = (p.get('m') ?? '').split(',').map(s => s.trim()).filter(s => /^\d{1,10}$/.test(s)).slice(0, 500);
  try {
    return NextResponse.json({ calls: await callsToday(ids, p.get('out') === '1', parseClient(p.get('client'))) });
  } catch (e) {
    console.error('[rop-kanban/control/calls]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Не удалось загрузить звонки' }, { status: 500 });
  }
}

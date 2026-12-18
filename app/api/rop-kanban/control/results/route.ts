import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { hasRopStale } from '@/lib/auth/perms';
import { R_PERIODS, filterResults, getResultsCached, type RPeriod } from '@/features/rop-kanban/engine/results';
import { parseClient } from '@/features/rop-kanban/engine/controlShared';

// «Висяки по РОПам», п.6–7: обучения и задачи с результатами за ?period=day|week|month (по умолчанию day).
// Вся компания; фильтр по структуре — на клиенте. Кэш 3 мин на период.
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasRopStale(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const sp = new URL(req.url).searchParams;
  const raw = sp.get('period');
  const client = parseClient(sp.get('client')); // ЧЛ/ЮЛ: только блоки по сделкам (большие чеки, повторка)
  const period: RPeriod = (R_PERIODS as readonly string[]).includes(raw ?? '') ? (raw as RPeriod) : 'day';
  try {
    return NextResponse.json(filterResults(await getResultsCached(period), client), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('[rop-kanban/control/results]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Не удалось посчитать обучения и задачи' }, { status: 500 });
  }
}

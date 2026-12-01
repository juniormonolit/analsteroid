import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { hasRopStale } from '@/lib/auth/perms';
import { fetchDealsByIds } from '@/lib/reports/dealsByIds';
import { getControlCached } from '@/features/rop-kanban/engine/control';
import { cachedResultDealIds } from '@/features/rop-kanban/engine/results';

// Дрилл-даун «Висяков»: сделки по явным id (как в основных отчётах — DealsListBody + fetchDealsByIds).
// Принимаются только id из уже посчитанного отчёта экрана (кэш сервера), чужие id отбрасываются — иначе маршрут
// раздавал бы любые сделки по номеру. До 1000 сделок в списке (потолок fetchDealsByIds), счётчики — по всем.
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasRopStale(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  let body: { ids?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Некорректный JSON' }, { status: 400 }); }
  const raw = Array.isArray(body.ids) ? body.ids.map(Number).filter(n => Number.isInteger(n) && n > 0) : [];
  if (!raw.length) return NextResponse.json({ deals: [], total_count: 0, total_amount: 0 });
  try {
    const r = await getControlCached();
    const allowed = cachedResultDealIds();
    for (const l of [r.unprocessed, r.repeatNew, r.reservations, r.reserveShare, r.priced, r.betterPrice, r.logistRequest, r.salesToday, r.resToday]) {
      for (const d of l) allowed.add(d.id);
    }
    const ids = [...new Set(raw)].filter(id => allowed.has(id)).slice(0, 5000);
    return NextResponse.json(await fetchDealsByIds(ids, 'kc'));
  } catch (e) {
    console.error('[rop-kanban/control/deals]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Не удалось загрузить сделки' }, { status: 500 });
  }
}

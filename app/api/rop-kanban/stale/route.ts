import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { hasRopStale } from '@/lib/auth/perms';
import { getStaleReportCached } from '@/features/rop-kanban/engine/stale';

// «Висяки» канбана РОПа: сделки в колонках циклов без звонка — по РОПам всей компании (ТЗ 2026-12-01_rop-cycles-control).
// Только чтение (sa, va). Доступ — hasRopStale (ключ section.rop_stale или супер-админ). Один расчёт на всех раз в 3 мин
// (getStaleReportCached: in-process, без дублей; после ошибки — пауза 2 мин) — F5 не плодит запросы.
export const dynamic = 'force-dynamic';

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasRopStale(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  try {
    const report = await getStaleReportCached();
    return NextResponse.json(report, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('[rop-kanban/stale]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Не удалось посчитать висяки' }, { status: 500 });
  }
}

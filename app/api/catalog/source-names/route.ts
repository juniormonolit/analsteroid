import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { getSessionScope } from '@/lib/org/sessionScope';
import { SOURCE_NAMES } from '@/lib/marketing/sourceNamesData';

// Названия источников (в них сайты и телефоны) для поиска в фильтре «Проект» (14199). В браузерный
// бандл они не входят: отдаём только тем, кому открыты отчёты по источникам (та же проверка, что
// у by-sources в /api/reports/run), остальным — пусто.
export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const allowed = (await getSessionScope(session)).kind === 'all';
  return NextResponse.json({ names: allowed ? SOURCE_NAMES : {} }, { headers: { 'Cache-Control': 'private, no-store' } });
}

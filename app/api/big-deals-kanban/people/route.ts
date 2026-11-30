import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { hasPerm } from '@/lib/auth/perms';
import { activeEmployees } from '@/features/big-deals-kanban/engine/people';

// Все активные сотрудники (engine/people.ts) — «Наблюдатели» и @-упоминание в карточке задачи канбана больших чеков.
// Гейт — как у остального канбана (section.repeat_kanban). Отдаёт только имя и должность/отдел.
export const dynamic = 'force-dynamic';

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasPerm(session, 'section.repeat_kanban')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  try {
    return NextResponse.json({ people: await activeEmployees() }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('[big-deals people]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Не удалось загрузить сотрудников' }, { status: 500 });
  }
}

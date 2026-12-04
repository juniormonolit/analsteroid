import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { repeatTaskDetails, TaskWindowError } from '@/features/repeat-kanban/engine/taskWindow';
import { fillFileNames } from '@/features/big-deals-kanban/engine/files';

// Окно задачи канбана повторных (ТЗ 03.12, п. 1–2): чат задачи целиком (лента TaskThread больших), телефоны клиента
// сделки, участники. Доступ — engine/taskWindow.ts (задача видна смотрящему: зона или участник).
export const dynamic = 'force-dynamic';

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await getSession().catch(() => null);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const d = await repeatTaskDetails(session, Number((await ctx.params).id));
    // Имена файлов — от имени смотрящего (как в больших, engine/files.ts); не вышло — «файл».
    await fillFileNames(d.chat, d.viewer.id).catch(() => {});
    return NextResponse.json(d, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    if (e instanceof TaskWindowError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error('[repeat task window]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Не удалось загрузить задачу' }, { status: 500 });
  }
}

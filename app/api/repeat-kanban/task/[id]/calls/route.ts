import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { listClientCalls } from '@/features/ai-analysis/engine/collect';
import { clientRefOf, dealContacts, repeatTaskForViewer, TaskWindowError } from '@/features/repeat-kanban/engine/taskWindow';

// «Звонки и ИИ» окна задачи повторки (ТЗ 03.12, п. 3): все звонки заказчика с текстами — тот же список, что во вкладке
// больших (CallsTab). Доступ — как к самой задаче; заказчик — из её сделки, не из запроса.
// va.calls: окно задачи показывает и звонки с метками not_cached / not_owner (includeFlagged) — исключение из
// правила #10823 по решению владельца 07.12 (CLAUDE.md, «Звонки: va.calls»): звонок по задаче был, РОП должен его видеть.
export const dynamic = 'force-dynamic';

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await getSession().catch(() => null);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const a = await repeatTaskForViewer(session, Number((await ctx.params).id));
    const ref = clientRefOf(await dealContacts(a.dealId));
    if (!ref) return NextResponse.json({ calls: [], noClient: true });
    return NextResponse.json({ calls: await listClientCalls(ref, true, { includeFlagged: true }) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    if (e instanceof TaskWindowError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error('[repeat task calls]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Не удалось загрузить звонки заказчика' }, { status: 500 });
  }
}

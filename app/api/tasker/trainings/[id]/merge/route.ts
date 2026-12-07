import { NextRequest, NextResponse } from 'next/server';
import { mergeEvents } from '@/features/tasker/trainings/engine/held';
import { parseId, withTrainingActor } from '../../_shared';

// «Объединить» (правка 07.12): { sourceId } — занятие того же тренера сливается в это (записи и задачи переезжают,
// исходное отменяется). Только тренер; исходное не должно быть проведено.
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const id = parseId((await ctx.params).id);
  if (!id) return NextResponse.json({ error: 'Некорректный id', code: 'bad_request' }, { status: 400 });
  return withTrainingActor('merge', async actor => {
    const b = (await req.json().catch(() => null)) as { sourceId?: unknown } | null;
    const src = parseId(String(b?.sourceId ?? ''));
    if (!src) return NextResponse.json({ error: 'Укажите занятие, которое присоединить', code: 'bad_request' }, { status: 400 });
    return NextResponse.json(await mergeEvents(actor, id, src));
  });
}

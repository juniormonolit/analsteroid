import { NextResponse } from 'next/server';
import { markHeld } from '@/features/tasker/trainings/engine/held';
import { parseId, withTrainingActor } from '../../_shared';

// «Проведено» (правка 07.12): только тренер, после начала. Неотмеченные → «не был»; задачи «был» закрываются тем же путём,
// что «Завершить», задачи «не был» — возвращаются в очередь тренера с пометкой. Повторный вызов — досинхронизация.
export const dynamic = 'force-dynamic';

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const id = parseId((await ctx.params).id);
  if (!id) return NextResponse.json({ error: 'Некорректный id', code: 'bad_request' }, { status: 400 });
  return withTrainingActor('held', async actor => NextResponse.json(await markHeld(actor, id)));
}

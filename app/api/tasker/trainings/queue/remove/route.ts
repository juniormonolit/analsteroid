import { NextRequest, NextResponse } from 'next/server';
import { removeFromQueue } from '@/features/tasker/trainings/engine/queue';
import { withTrainingActor } from '../../_shared';

// «Убрать из очереди»: { taskId, reason } — тренер отменяет задачу «Теория» с комментарием в Битрикс.
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  return withTrainingActor('queue remove', async actor => NextResponse.json(await removeFromQueue(actor, await req.json().catch(() => null))));
}

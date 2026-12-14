import { NextRequest, NextResponse } from 'next/server';
import { closeAsTrained } from '@/features/tasker/trainings/engine/queue';
import { withTrainingActor } from '../../_shared';

// «Закрыть как пройденную»: { taskId } — менеджер уже был на занятии по теме; задача закрывается как выполненная (тренер).
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  return withTrainingActor('queue close-trained', async actor => NextResponse.json(await closeAsTrained(actor, await req.json().catch(() => null))));
}

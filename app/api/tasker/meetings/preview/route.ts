// Задачник: кто попадёт в участники собрания — до сохранения (собрание 30.11, п.6: «5 минутка» по отделу ушла на 61 человека).
// POST { departmentIds, personIds, organizerId } → итоговый состав (люди отделов с поддеревом + отдельные люди, без организатора).
import { NextRequest, NextResponse } from 'next/server';
import { taskerAuth } from '@/features/tasker/engine/http';
import { errorResponse } from '@/features/tasker/engine/config';
import { participantsOf } from '@/features/tasker/meetings/engine/store';
import type { TaskerMeetingPreviewResponse } from '@/features/tasker/types';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const auth = await taskerAuth();
  if (auth instanceof Response) return auth;
  try {
    const b = (await req.json().catch(() => null) ?? {}) as { departmentIds?: unknown; personIds?: unknown; organizerId?: unknown };
    const deptIds = Array.isArray(b.departmentIds) ? b.departmentIds.filter((x): x is string => typeof x === 'string').slice(0, 50) : [];
    const personIds = Array.isArray(b.personIds) ? b.personIds.map(Number).filter(n => Number.isInteger(n) && n > 0).map(String).slice(0, 500) : [];
    const organizer = Number(b.organizerId);
    const participants = await participantsOf({
      dept_ids: deptIds, person_ids: personIds,
      organizer_bitrix_id: Number.isInteger(organizer) && organizer > 0 ? String(organizer) : '',
    });
    const out: TaskerMeetingPreviewResponse = { participants };
    return NextResponse.json(out);
  } catch (e) { return errorResponse(e); }
}

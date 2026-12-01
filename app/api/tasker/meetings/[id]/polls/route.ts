// Задачник: опросы после вхождений одного собрания (ТЗ tz/2026-11-30_tasker.md п.8) — светофор, кого спросили, ответы,
// доля 🟢 организатора за неделю/месяц. Видят админы+ и директор; организатору (не админу) — 403: РОПу об опросе не сообщаем.
// Без миграции 307 — { ready: false, polls: [] }.
import { NextRequest, NextResponse } from 'next/server';
import { taskerAuth, intParam } from '@/features/tasker/engine/http';
import { errorResponse, mskToday, TaskerError } from '@/features/tasker/engine/config';
import { getMeeting, getMeetingRow } from '@/features/tasker/meetings/engine/store';
import { canViewMeetingPolls, loadPollViews, organizerPollStats } from '@/features/tasker/meetings/polls/store';
import type { MeetingPollsResponse } from '@/features/tasker/meetings/polls/types';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Ctx) {
  const auth = await taskerAuth();
  if (auth instanceof Response) return auth;
  try {
    const id = intParam((await ctx.params).id);
    if (!id) throw new TaskerError('Некорректный id');
    const row = await getMeetingRow(id);
    if (!row) throw new TaskerError('Собрание не найдено', 'forbidden', 404);
    await getMeeting(auth.session, auth.scope, id); // видимость собрания — тем же правилом, что карточка
    if (!canViewMeetingPolls(auth.session, row.organizer_bitrix_id)) throw new TaskerError('Нет доступа к опросам', 'forbidden', 403);
    const to = mskToday();
    const from = new Date(Date.parse(`${to}T00:00:00Z`) - 89 * 86400_000).toISOString().slice(0, 10);
    const [polls, stats] = await Promise.all([
      loadPollViews({ meetingId: id, from, to, limit: 90 }),
      organizerPollStats(row.organizer_bitrix_id),
    ]);
    const out: MeetingPollsResponse = { polls: polls ?? [], stats, ready: polls !== null };
    return NextResponse.json(out);
  } catch (e) { return errorResponse(e); }
}

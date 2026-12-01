// Задачник → «Опросы собраний» (ТЗ tz/2026-11-30_tasker.md п.8): шаблоны опроса после планёрки. Админы+ (canManagePolls).
// GET — список (+ включена ли функция бота, накачена ли миграция 307), POST — новый шаблон.
import { NextRequest, NextResponse } from 'next/server';
import { taskerAuth } from '@/features/tasker/engine/http';
import { errorResponse } from '@/features/tasker/engine/config';
import { channelEnabled } from '@/lib/bitrix/notify';
import { canManagePolls, createPollTemplate, listPollTemplates } from '@/features/tasker/meetings/polls/store';
import type { PollTemplatesResponse } from '@/features/tasker/meetings/polls/types';

export const dynamic = 'force-dynamic';

export async function GET() {
  const auth = await taskerAuth();
  if (auth instanceof Response) return auth;
  if (!canManagePolls(auth.session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  try {
    const [templates, enabled] = await Promise.all([listPollTemplates(), channelEnabled('tasker_meeting_polls').catch(() => false)]);
    const out: PollTemplatesResponse = { templates: templates ?? [], channelEnabled: enabled, ready: templates !== null };
    return NextResponse.json(out);
  } catch (e) { return errorResponse(e); }
}

export async function POST(req: NextRequest) {
  const auth = await taskerAuth();
  if (auth instanceof Response) return auth;
  try {
    const id = await createPollTemplate(auth.session, await req.json().catch(() => null));
    return NextResponse.json({ id });
  } catch (e) { return errorResponse(e); }
}

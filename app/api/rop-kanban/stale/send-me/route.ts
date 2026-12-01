import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { hasRopStale } from '@/lib/auth/perms';
import { sendRopCyclesToMe } from '@/lib/jobs/ropCycles';

// «Прислать отчёт мне»: текст последней прошедшей проверки (до 12:00 — на сейчас) только нажавшему, ботом «Аналитик».
// Пробная отправка: идёт и при выключенной функции rop_cycles, снимок не пишет.
export const dynamic = 'force-dynamic';

export async function POST() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasRopStale(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  if (!session.bitrixUserId) return NextResponse.json({ error: 'У вашего пользователя не указан Битрикс-id — некуда отправить' }, { status: 400 });
  try {
    const r = await sendRopCyclesToMe(session.bitrixUserId);
    return NextResponse.json(r);
  } catch (e) {
    console.error('[rop-kanban/stale/send-me]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Не удалось отправить' }, { status: 500 });
  }
}

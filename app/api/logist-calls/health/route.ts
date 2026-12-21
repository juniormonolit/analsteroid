import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { canSeeLogistCalls } from '@/features/logist-calls/access';
import { loadLogistCallsHealth } from '@/features/logist-calls/engine/health';

// «Звонки логистов → кого чинить»: состояние звонков/записей/расшифровок по каждому логисту (владелец 21.12).
// Номера и тексты не отдаём — только счётчики. Директор+ и руководитель логистики (canSeeLogistCalls).
export const dynamic = 'force-dynamic';

export async function GET() {
  const session = await getSession().catch(() => null);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!canSeeLogistCalls(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  try {
    return NextResponse.json(await loadLogistCallsHealth());
  } catch (e) {
    console.error('[logist-calls/health]', e);
    const msg = e instanceof Error ? e.message : '';
    if (/permission denied/i.test(msg)) return NextResponse.json({ error: 'Нет доступа к звонкам в базе (va.calls_logist / va.logist_bitrix_map): роли приложения нужен GRANT SELECT' }, { status: 503 });
    return NextResponse.json({ error: 'Не удалось собрать состояние звонков' }, { status: 500 });
  }
}

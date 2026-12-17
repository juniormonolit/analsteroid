import { NextRequest, NextResponse } from 'next/server';
import type { LogistsResponse } from '@/features/logist-kanban/engine/requests/contract';
import { NO_STORE, withActor } from '@/features/logist-kanban/engine/requests/http';
import { listPickableLogists } from '@/features/logist-kanban/engine/org/pick';

// GET /api/logist-kanban/logists?groupId=&order=heads — исполнители для формы «Запрос логисту» (16.12): логисты оргструктуры
// логистики + их руководители (+ руководитель логистики). Только имена и роли — без задач и зон, видно любому, кто
// создаёт запрос (как список очередей).
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return withActor('logists', async () => {
    const g = Number(req.nextUrl.searchParams.get('groupId'));
    const res: LogistsResponse = { logists: await listPickableLogists(Number.isInteger(g) && g > 0 ? g : null,
      req.nextUrl.searchParams.get('order') === 'heads' ? 'heads' : 'queue') };
    return NextResponse.json(res, { headers: NO_STORE });
  });
}

import { NextRequest, NextResponse } from 'next/server';
import { buildBoard, parseBoardFilters } from '@/features/logist-kanban/engine/tasks/board';
import { NO_STORE, withViewer } from '@/features/logist-kanban/engine/tasks/http';

// Доска запросов логистам v2 (задачи Битрикса): GET ?view=board|deals&project=&logist=&manager=&status=&from=&to=&q=
// → LogistBoardResponse (engine/tasks/contract.ts). Открытые — живьём из REST (снимок 2,5 мин), закрытые — sa.bitrix_task_current.
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  return withViewer('board', async v => NextResponse.json(await buildBoard(v, parseBoardFilters(req.nextUrl.searchParams)), { headers: NO_STORE }));
}

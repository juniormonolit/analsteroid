import { NextRequest, NextResponse } from 'next/server';
import { buildDetails } from '@/features/logist-kanban/engine/tasks/details';
import { err, NO_STORE, parseId, withViewer } from '@/features/logist-kanban/engine/tasks/http';
import type { LogistTaskDetailsResponse } from '@/features/logist-kanban/engine/tasks/contract';

// Карточка задачи-запроса: задача, описание, результаты, чат с файлами → LogistTaskDetailsResponse.
// Только задачи проектов снабжения и только видимые смотрящему (canSeeTask).
export const dynamic = 'force-dynamic';

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const taskId = parseId((await ctx.params).id);
  if (!taskId) return err('Некорректная задача', 400, 'invalid');
  return withViewer('task', async v => NextResponse.json({ ...(await buildDetails(taskId, v)), viewer: v.viewer } satisfies LogistTaskDetailsResponse, { headers: NO_STORE }));
}

// Задачник: задача открыта — отметить просмотренной (индикатор «новое», engine/board.ts, миграция 323). Ответ — прошлая
// отметка (prev): по ней лента рисует разделитель «— новое с прошлого раза —». Пишет только отметку ТЕКУЩЕГО
// пользователя и данных задачи не отдаёт — поэтому без проверки зоны (как /api/big-deals-kanban/task/[id]/seen).
import { NextResponse } from 'next/server';
import { taskerAuth, intParam } from '@/features/tasker/engine/http';
import { markTaskSeen } from '@/features/tasker/engine/board';

export const dynamic = 'force-dynamic';

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await taskerAuth();
  if (auth instanceof Response) return auth;
  const id = intParam((await params).id);
  if (!id) return NextResponse.json({ error: 'Некорректный id' }, { status: 400 });
  try {
    return NextResponse.json({ prev: await markTaskSeen(String(auth.session.id), id) });
  } catch (e) {
    if ((e as { code?: string })?.code !== '42P01') console.warn('[tasker seen]', e instanceof Error ? e.message : e);
    return NextResponse.json({ prev: null });
  }
}

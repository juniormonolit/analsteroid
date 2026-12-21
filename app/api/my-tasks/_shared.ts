// Общее для роутов /api/my-tasks/*: сессия + право section.my_tasks + срез данных; ошибки движка → JSON.
import { NextResponse } from 'next/server';
import { taskerAuth } from '@/features/tasker/engine/http';
import { MyTasksError } from '@/features/my-tasks/engine/service';

export const myTasksAuth = () => taskerAuth('section.my_tasks');

export function fail(e: unknown, where: string): Response {
  if (e instanceof MyTasksError) return NextResponse.json({ error: e.message }, { status: e.status });
  console.error(`[my-tasks ${where}]`, e instanceof Error ? e.message : e);
  return NextResponse.json({ error: 'Не удалось загрузить задачи' }, { status: 500 });
}

export const noStore = { 'Cache-Control': 'no-store' };

// Обвязка роутов app/api/logist-kanban/org/*: только руководитель логистики / админ / супер-админ (canManageLogistKanban).
import { NextResponse } from 'next/server';
import { getSession, type SessionUser } from '@/lib/auth/session';
import { canManageLogistKanban } from '../requests/actor';
import { OrgInputError } from './repo';

export const NO_STORE = { 'Cache-Control': 'no-store' };

export function orgErr(error: string, status: number): NextResponse {
  return NextResponse.json({ error }, { status, headers: NO_STORE });
}

export async function withOrgAdmin(tag: string, fn: (s: SessionUser) => Promise<Response>): Promise<Response> {
  const session = await getSession();
  if (!session) return orgErr('Unauthorized', 401);
  if (!canManageLogistKanban(session)) return orgErr('Оргструктуру логистики настраивает руководитель логистики или админ', 403);
  try {
    return await fn(session);
  } catch (e) {
    if (e instanceof OrgInputError) return orgErr(e.message, 400);
    if ((e as { code?: string }).code === '42P01') return orgErr('Таблицы оргструктуры ещё не созданы (миграция 313)', 503);
    console.error(`[logist-org] ${tag}`, e);
    return orgErr(e instanceof Error && tag === 'seed' ? `Посев не удался: ${e.message}` : 'Внутренняя ошибка', 500);
  }
}

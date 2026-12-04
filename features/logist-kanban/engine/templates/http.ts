// Обвязка роутов app/api/logist-kanban/templates/*: сессия → logistScope → обработчик; TemplateError → 4xx.
// Своя (не engine/requests/http.ts черновика — его уберёт сессия уборки).
import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { logistScope, type LogistScope } from '../org/scope';
import { TemplateError } from './validate';

export const NO_STORE = { 'Cache-Control': 'no-store' };

export function err(message: string, status: number): NextResponse {
  return NextResponse.json({ error: message }, { status, headers: NO_STORE });
}

export async function withScope(
  label: string,
  fn: (scope: LogistScope, actorId: string) => Promise<NextResponse>,
): Promise<NextResponse> {
  const session = await getSession();
  if (!session) return err('Unauthorized', 401);
  try {
    return await fn(await logistScope(session), session.id);
  } catch (e) {
    if (e instanceof TemplateError) return err(e.message, e.status);
    console.error(`[logist templates ${label}]`, e instanceof Error ? e.message : e);
    return err('Не удалось выполнить действие с шаблонами', 500);
  }
}

export async function jsonBody(req: Request): Promise<unknown> {
  const b = await req.json().catch(() => undefined);
  if (b === undefined) throw new TemplateError('Некорректный запрос');
  return b;
}

export function parseId(raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new TemplateError('Некорректный id шаблона');
  return n;
}

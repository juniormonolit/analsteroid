// Обвязка роутов app/api/logist-kanban/v2/*. Доступ — любой вошедший (менеджер видит свои запросы, логист — свои
// проекты); данные режет logistScope/canSeeTask. Ошибки — { error, code } (contract.ts LogistApiError).
import { NextResponse } from 'next/server';
import { getSession, type SessionUser } from '@/lib/auth/session';
import type { LogistApiError, LogistErrorCode } from './contract';
import { viewerOf, type Viewer } from './board';
import { TaskReadError } from './details';
import { LogistActionError } from './actions';

export const NO_STORE = { 'Cache-Control': 'no-store' };

export function err(error: string, status: number, code?: LogistErrorCode): NextResponse {
  return NextResponse.json({ error, ...(code ? { code } : {}) } satisfies LogistApiError, { status, headers: NO_STORE });
}

export async function withViewer(tag: string, fn: (v: Viewer, s: SessionUser) => Promise<Response>): Promise<Response> {
  const session = await getSession();
  if (!session) return err('Unauthorized', 401);
  try {
    return await fn(await viewerOf(session), session);
  } catch (e) {
    if (e instanceof LogistActionError || e instanceof TaskReadError) return err(e.message, e.status, e.code);
    console.error(`[logist-v2] ${tag}`, e instanceof Error ? e.message : e);
    return err('Не удалось прочитать задачи Битрикса — повторите', 502, 'bitrix');
  }
}

export function parseId(raw: string): number | null {
  return /^\d{1,12}$/.test(raw) ? Number(raw) : null;
}

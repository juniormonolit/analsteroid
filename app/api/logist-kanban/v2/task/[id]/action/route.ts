import { NextRequest, NextResponse } from 'next/server';
import { takeAttachmentsNamed } from '@/features/repeat-kanban/engine/attachments';
import { isActionType, runAction } from '@/features/logist-kanban/engine/tasks/actions';
import { err, NO_STORE, parseId, withViewer } from '@/features/logist-kanban/engine/tasks/http';
import type { LogistActionResponse, LogistTaskAction } from '@/features/logist-kanban/engine/tasks/contract';

// Действие над задачей-запросом (engine/tasks/actions.ts): take | message | answer | ask | return | accept | reassign | competitor.
// Права и видимость — в движке (перечитывает задачу). attachments — токены POST /v2/upload.
// Лог — только логин, тип, id и методы Битрикса (без текстов: ПДн клиентов).
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const taskId = parseId((await ctx.params).id);
  if (!taskId) return err('Некорректная задача', 400, 'invalid');
  const body = await req.json().catch(() => null) as (LogistTaskAction & { attachments?: unknown }) | null;
  if (!body || !isActionType(body.type)) return err('Некорректное действие', 400, 'invalid');
  return withViewer('action', async (v, session) => {
    const files = body.attachments !== undefined ? takeAttachmentsNamed(session.login, body.attachments) : [];
    if (Array.isArray(body.attachments) && body.attachments.length && !files.length) {
      return err('Загруженные файлы устарели — прикрепите их ещё раз', 409, 'invalid');
    }
    try {
      const r = await runAction(taskId, body, { ...v, name: session.displayName || session.login, login: session.login }, files);
      console.info(`[logist-v2 action] ${session.login} ${body.type} task=${taskId}${r.noop ? ' NOOP' : ''}${r.viaWebhook ? ' VIA-WEBHOOK' : ''} calls=${r.methods.join(',')}`);
      const { methods: _m, viaWebhook: _w, ...out } = r;
      void _m; void _w;
      return NextResponse.json(out satisfies LogistActionResponse, { headers: NO_STORE });
    } catch (e) {
      console.info(`[logist-v2 action] ${session.login} ${body.type} task=${taskId} ОТКАЗ: ${(e as { code?: string }).code ?? 'error'}`);
      throw e;
    }
  });
}

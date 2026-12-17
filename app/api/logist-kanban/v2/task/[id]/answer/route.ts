import { NextRequest, NextResponse } from 'next/server';
import { err, NO_STORE, parseId, withViewer } from '@/features/logist-kanban/engine/tasks/http';
import { openAnswer } from '@/features/logist-kanban/engine/answer/open';
import { AnswerRecent, sendAnswer } from '@/features/logist-kanban/engine/answer/send';
import type { AnswerOpenResponse, AnswerSendBody, AnswerSendResponse } from '@/features/logist-kanban/engine/answer/contract';

// «Ответить на запрос» (engine/answer/*, инструкция коллег MONOLITIKA_BUTTON.md). Только логисту / руководителю
// снабжения — проверка в движке (canAnswer), видимость задачи — та же, что у карточки.
//   GET  — открытие формы (только чтение Битрикса и сервиса ответов)
//   POST — отправка по шагам п. 5; блокировка по задаче, повтор в окне — только с force.
// Лог — логин, id задачи, статусы шагов. Без текстов и цен (ПДн клиентов, коммерция).
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const taskId = parseId((await ctx.params).id);
  if (!taskId) return err('Некорректная задача', 400, 'invalid');
  return withViewer('answer-open', async (v, s) =>
    NextResponse.json(await openAnswer(taskId, v, s.displayName || s.login) satisfies AnswerOpenResponse, { headers: NO_STORE }));
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const taskId = parseId((await ctx.params).id);
  if (!taskId) return err('Некорректная задача', 400, 'invalid');
  const body = await req.json().catch(() => null) as AnswerSendBody | null;
  if (!body) return err('Некорректный ответ', 400, 'invalid');
  return withViewer('answer-send', async (v, s) => {
    try {
      const r = await sendAnswer(taskId, v, s.displayName || s.login, body);
      console.info(`[logist-answer] ${s.login} task=${taskId}${r.dryRun ? ' DRY-RUN' : ''}${r.viaWebhook ? ' VIA-WEBHOOK' : ''} ${r.steps.map(x => `${x.key}:${x.status}`).join(',')}`);
      return NextResponse.json(r satisfies AnswerSendResponse, { headers: NO_STORE });
    } catch (e) {
      if (e instanceof AnswerRecent) {
        return NextResponse.json({ error: e.message, code: e.code, recentAt: e.at }, { status: 409, headers: NO_STORE });
      }
      console.info(`[logist-answer] ${s.login} task=${taskId} ОТКАЗ: ${(e as { code?: string }).code ?? 'error'}`);
      throw e;
    }
  });
}

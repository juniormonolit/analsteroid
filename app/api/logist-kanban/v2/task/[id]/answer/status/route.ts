import { NextRequest, NextResponse } from 'next/server';
import { err, NO_STORE, parseId, withViewer } from '@/features/logist-kanban/engine/tasks/http';
import { answerFlags } from '@/features/logist-kanban/engine/answer/config';
import { canAnswer } from '@/features/logist-kanban/engine/answer/open';
import type { AnswerStatusResponse } from '@/features/logist-kanban/engine/answer/contract';

// Режим кнопки «Ответить на запрос»: наша форма (LOGIST_ANSWER_FORM) или задача в Битриксе с кнопкой коллег.
// Дёшево — без Битрикса; белые списки и сделку проверяет открытие формы. Не-логисту — 403.
export const dynamic = 'force-dynamic';

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const taskId = parseId((await ctx.params).id);
  if (!taskId) return err('Некорректная задача', 400, 'invalid');
  return withViewer('answer-status', async v => {
    if (!canAnswer(v)) return err('Отвечать на запрос могут только логисты', 403, 'forbidden');
    return NextResponse.json({ formEnabled: answerFlags().form } satisfies AnswerStatusResponse, { headers: NO_STORE });
  });
}

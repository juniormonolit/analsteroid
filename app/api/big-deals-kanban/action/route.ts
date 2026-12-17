import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { hasPerm } from '@/lib/auth/perms';
import { bigActor } from '@/features/big-deals-kanban/engine/actor';
import { BigActionError, runBigAction } from '@/features/big-deals-kanban/engine/actions';
import { takeAttachmentsNamed } from '@/features/repeat-kanban/engine/attachments';
import type { BigAction } from '@/features/big-deals-kanban/engine/types';
import { withNote } from '@/features/big-deals-kanban/engine/taskNotes';
import { publicCard } from '@/features/big-deals-kanban/engine/filters';
import { markSeen } from '@/features/big-deals-kanban/engine/fresh';
import { logBigAction } from '@/lib/activity/services';

// Действия канбана больших чеков (engine/actions.ts). Гейт — section.repeat_kanban (те же роли продаж),
// зона — ropScope/scopeManagers, как у канбана повторных: РОП — свои отделы с поддеревом, менеджер — себя.
// move/reassign/accept/return/complete/participants/renew/deadline — только canManage; comment — любой, кто видит задачу;
// deal_stage — РОП зоны или ответственный по сделке, только токеном нажавшего (engine/dealStage.ts).
// ?dry=1 — сухой прогон (только админу/полной зоне): ничего не пишет, отдаёт список REST-вызовов.
export const dynamic = 'force-dynamic';

const TYPES = new Set(['move', 'reassign', 'comment', 'accept', 'approve', 'return', 'complete', 'participants', 'renew', 'deadline', 'related_comment', 'edit_comment', 'deal_stage']);

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasPerm(session, 'section.repeat_kanban')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const body = await req.json().catch(() => null) as (BigAction & { attachments?: unknown }) | null;
  if (!body || typeof body.type !== 'string' || !TYPES.has(body.type)) return NextResponse.json({ error: 'Некорректный запрос' }, { status: 400 });
  try {
    const actor = { ...(await bigActor(session)), login: session.login };
    const dryRun = req.nextUrl.searchParams.get('dry') === '1';
    if (dryRun && actor.zone !== 'all') return NextResponse.json({ error: 'Сухой прогон — только админу' }, { status: 403 });
    const named = body.type === 'comment' || body.type === 'related_comment' || body.type === 'reassign' || body.type === 'return' || body.type === 'accept' ? takeAttachmentsNamed(session.login, body.attachments) : [];
    // Токены есть, а файлов нет — истекли (30 мин) или сервер перезапускался: сказать прямо, а не отправить сообщение без файла.
    if (Array.isArray(body.attachments) && body.attachments.length && !named.length) {
      return NextResponse.json({ error: 'Загруженные файлы устарели — прикрепите их ещё раз' }, { status: 409 });
    }
    const r = await runBigAction(body, actor, { dryRun, fileNames: new Map(named.map(f => [f.diskId, f.name])) }, named.map(f => f.diskId));
    // Своё действие — не «новое» для себя: отметить карточку просмотренной (engine/fresh.ts).
    if (!dryRun) await markSeen(String(session.id), Number(body.taskId)).catch(() => null);
    if (!dryRun && !r.noop) void logBigAction(session, body, r.card?.deal?.id ?? null, r.log);
    console.info(`[big-deals action] ${session.login} ${body.type} task=${body.taskId}${r.noop ? ' NOOP(уже)' : ''}${dryRun ? ' DRY' : ''}${r.viaWebhook ? ' VIA-WEBHOOK' : ''} calls=${r.calls.map(c => c.method).join(',')}`);
    return NextResponse.json({ ok: true, card: (await withNote(r.card ? publicCard(r.card) : null)) ?? undefined, warnings: r.warnings.length ? r.warnings : undefined, ...(r.noop ? { noop: r.noop } : {}), ...(dryRun ? { calls: r.calls } : {}) });
  } catch (e) {
    if (e instanceof BigActionError) {
      // Отказы тоже в лог: 23.11 «не ставится менеджер» — в логе не было ни попытки, ни причины.
      console.info(`[big-deals action] ${session.login} ${body.type} task=${body.taskId} ОТКАЗ ${e.status}: ${e.message}`);
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    console.error('[big-deals action]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Не удалось выполнить действие — повторите или откройте задачу в Битриксе' }, { status: 500 });
  }
}

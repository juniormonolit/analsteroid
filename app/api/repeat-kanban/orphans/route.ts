// «Ничьи задачи» (features/repeat-kanban/engine/orphans.ts): GET — список в зоне + кому отдать; POST — передать.
// Права: section.repeat_kanban и РОП (в зоне есть кто-то кроме него) или полный доступ — как «Разобрать»/«Выдать».
import { NextRequest, NextResponse } from 'next/server';
import { getSession, type SessionUser } from '@/lib/auth/session';
import { hasPerm } from '@/lib/auth/perms';
import { ropScope } from '@/features/tv/engine/access';
import { scopeManagers } from '@/features/rop-kanban/engine/kanban';
import { fetchManagerLoad } from '@/features/repeat-kanban/engine/board';
import { fetchKanbanSettings } from '@/features/repeat-kanban/engine/settings';
import { logEvent, newRequestId } from '@/features/repeat-kanban/engine/log';
import { assignOrphan, listOrphans, notWorkingCheck, OrphanError, type AssignResult } from '@/features/repeat-kanban/engine/orphans';

export const dynamic = 'force-dynamic';
/** За один запрос — не больше (Битрикс: ~5 вызовов на задачу); интерфейс шлёт пачками и показывает ход. */
const MAX_PER_REQUEST = 25;

async function guard(): Promise<{ session: SessionUser; error?: undefined } | { error: NextResponse; session?: undefined }> {
  const session = await getSession();
  if (!session) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  if (!hasPerm(session, 'section.repeat_kanban')) return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) };
  return { session };
}

async function zoneData(session: SessionUser) {
  const scope = await ropScope(session);
  const managers = await scopeManagers(scope);
  const canManage = scope.full || (!scope.selfOnly && managers.some(m => m.id !== session.bitrixUserId));
  return { scope, managers, canManage };
}

export async function GET() {
  const g = await guard();
  if (g.error) return g.error;
  try {
    const z = await zoneData(g.session);
    if (!z.canManage) return NextResponse.json({ error: 'Ничьи задачи раскидывают РОПы и админы' }, { status: 403 });
    const list = await listOrphans(z.scope, z.managers);
    const load = await fetchManagerLoad(list.recipients.map(m => m.id));
    return NextResponse.json({ ...list, recipients: list.recipients.map(m => ({ ...m, load: load[m.id] ?? 0 })) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('[repeat-kanban orphans]', e);
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const g = await guard();
  if (g.error) return g.error;
  const session = g.session;
  const body = await req.json().catch(() => ({})) as { assignments?: unknown };
  const raw = Array.isArray(body.assignments) ? body.assignments : [];
  const items = raw.map(x => x as { taskId?: unknown; to?: unknown })
    .map(x => ({ taskId: Number(x.taskId), to: String(x.to ?? '') }))
    .filter(x => Number.isInteger(x.taskId) && x.taskId > 0 && /^\d{1,10}$/.test(x.to));
  if (!items.length) return NextResponse.json({ error: 'Не выбрано, что и кому передать' }, { status: 400 });
  if (items.length > MAX_PER_REQUEST) return NextResponse.json({ error: `Не больше ${MAX_PER_REQUEST} задач за раз` }, { status: 400 });
  try {
    const z = await zoneData(session);
    if (!z.canManage) return NextResponse.json({ error: 'Ничьи задачи раскидывают РОПы и админы' }, { status: 403 });
    // Свежий список зоны — источник правды: задача должна быть ничьей и в зоне, получатель — действующий из зоны.
    const [list, settings] = await Promise.all([listOrphans(z.scope, z.managers), fetchKanbanSettings()]);
    const creatorGone = async (id: string) => (await notWorkingCheck([id]))(id);
    const byTask = new Map(list.tasks.map(t => [t.taskId, t]));
    const owners = new Map(list.owners.map(o => [o.id, o]));
    const to = new Map(list.recipients.map(m => [m.id, m.name]));
    const rid = newRequestId();
    const results: AssignResult[] = [];
    for (const it of items) {
      const task = byTask.get(it.taskId);
      if (!task) { results.push({ taskId: it.taskId, ok: false, detail: 'Задачи нет среди ничьих вашей зоны — обновите список' }); continue; }
      if (!to.has(it.to)) { results.push({ taskId: it.taskId, ok: false, detail: 'Получатель — не действующий менеджер вашей зоны' }); continue; }
      const owner = owners.get(task.ownerId);
      let res: AssignResult;
      try {
        res = await assignOrphan({ task, to: it.to, actorId: session.bitrixUserId, actorName: session.displayName, ownerName: owner?.name ?? `#${task.ownerId}`,
          reassignDeal: settings.reassignEnabled, creatorGone });
      } catch (e) {
        res = { taskId: it.taskId, ok: false, detail: e instanceof OrphanError || e instanceof Error ? e.message : String(e) };
      }
      results.push(res);
      if (res.ok) {
        await logEvent(session, { type: 'orphan_task_assigned', requestId: rid, clientKey: task.clientKey, managerId: task.ownerId, dealId: task.dealId, taskId: task.taskId,
          payload: { from: task.ownerId, to: it.to, reason: owner?.reason ?? null, detail: res.detail } });
        if (res.dealReassigned) {
          await logEvent(session, { type: 'manager_reassigned', requestId: rid, clientKey: res.dealReassigned.clientKey, managerId: task.ownerId, dealId: res.dealReassigned.dealId, taskId: task.taskId,
            payload: { from: res.dealReassigned.from, to: res.dealReassigned.to, workflowId: res.dealReassigned.workflowId, via: 'orphans' } });
        }
      }
      await new Promise(r => setTimeout(r, 250)); // Битрикс — вежливо
    }
    return NextResponse.json({ results, names: Object.fromEntries(to) });
  } catch (e) {
    console.error('[repeat-kanban orphans POST]', e);
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

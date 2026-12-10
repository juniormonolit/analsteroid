import { NextRequest, NextResponse } from 'next/server';
import { err, NO_STORE, parseId, withViewer } from '@/features/logist-kanban/engine/tasks/http';
import { buildTaskSuppliers, canSeeSuppliers } from '@/features/logist-kanban/engine/suppliers/forTask';

// «Поставщики и закупки» по позициям задачи-запроса → LogistSuppliersResponse (engine/suppliers/contract.ts).
// Только логисту / руководителю снабжения: менеджеру 403 ДО чтения задачи (закупочные цены и контакты — ПДн).
// Видимость самой задачи — та же canSeeTask, что у карточки.
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const taskId = parseId((await ctx.params).id);
  if (!taskId) return err('Некорректная задача', 400, 'invalid');
  return withViewer('suppliers', async v => {
    if (!canSeeSuppliers(v)) return err('Поставщики и закупки видны только логистам', 403, 'forbidden');
    return NextResponse.json(await buildTaskSuppliers(taskId, v), { headers: NO_STORE });
  });
}

import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { hasRopStale } from '@/lib/auth/perms';
import { buildSalesOrgTree } from '@/lib/org/salesOrgTree';

// Дерево «Отдел продаж» до менеджеров для фильтра «Висяков» (тот же построитель, что у аудитории сценариев бота).
export const dynamic = 'force-dynamic';

let memo: { at: number; tree: Awaited<ReturnType<typeof buildSalesOrgTree>> } | null = null;

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasRopStale(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  if (!memo || Date.now() - memo.at > 10 * 60_000) memo = { at: Date.now(), tree: await buildSalesOrgTree() };
  return NextResponse.json({ tree: memo.tree });
}

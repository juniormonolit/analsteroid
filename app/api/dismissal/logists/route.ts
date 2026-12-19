import { NextResponse } from 'next/server';
import { dismissalFail, dismissalScopedGuard } from '@/features/dismissal/engine/http';
import { listPickableLogists } from '@/features/logist-kanban/engine/org/pick';

export const dynamic = 'force-dynamic';

// Логисты для шага «Логистика» (получатель запросов уволенного): оргструктура логистики, руководители сверху.
// Не режется срезом продажных отделов инициатора — логисты вне них; доступ — как у остальных ручек Увольнятора.
export async function GET() {
  const g = await dismissalScopedGuard();
  if (g.error) return g.error;
  try {
    return NextResponse.json({ logists: await listPickableLogists(null, 'heads') });
  } catch (e) {
    return dismissalFail(e, 'logists');
  }
}

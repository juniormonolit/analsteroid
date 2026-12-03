import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { hasPerm } from '@/lib/auth/perms';
import { analyticsDb } from '@/lib/db/clients';
import { nextActivityAtSql, nextActivityKindSql } from '@/lib/reports/nextActivity';
import { ACTIVITY_TYPE_LABELS } from '@/app/api/reports/deal/activities/route';

// Стадия и «Дело на» по сделкам задачи — шапка окна приёмки задачи канбана повторных
// (РОП 03.12: «не хватает информации, на какой стадии сделка и на когда менеджер поставил дело»).
// Один запрос на открытие окна, все сделки сразу. «Дело на» — общий хелпер отчётов
// (lib/reports/nextActivity.ts): те же определения, что у колонки «Дело на», и тот же источник снимка.
export const dynamic = 'force-dynamic';

export interface RepeatDealInfo {
  dealId: number;
  stageName: string | null;
  /** WORK / WON / LOSS — закрытая сделка дела не показывает. */
  stageType: string | null;
  funnelName: string | null;
  /** Срок ближайшего открытого дела; null — дела нет (или сделка закрыта). */
  nextActivityAt: string | null;
  /** Тип этого дела по-русски («Звонок», «Дело»…), null — неизвестен. */
  nextActivityType: string | null;
  /** Тема дела из Битрикса. */
  nextActivityName: string | null;
}

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasPerm(session, 'section.repeat_kanban')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const ids = [...new Set((req.nextUrl.searchParams.get('ids') ?? '').split(',').map(Number)
    .filter(n => Number.isInteger(n) && n > 0))].slice(0, 10);
  if (!ids.length) return NextResponse.json({ deals: [] });
  try {
    const r = await analyticsDb().query<{
      deal_id: string; stage_name: string | null; stage_type: string | null; funnel_name: string | null;
      next_activity_at: Date | null; next_activity: { type: string | null; name: string | null } | null;
    }>(`
      SELECT d.deal_id, s.name AS stage_name, s.stage_type, f.name AS funnel_name,
             ${nextActivityAtSql('d', 's')} AS next_activity_at,
             ${nextActivityKindSql('d', 's')} AS next_activity
        FROM deals d
        LEFT JOIN stages s  ON s.id = d.stage_id
        LEFT JOIN funnels f ON f.id = d.funnel_id
       WHERE d.deal_id = ANY($1::bigint[])`, [ids]);
    const byId = new Map(r.rows.map(x => [Number(x.deal_id), x]));
    const deals: RepeatDealInfo[] = ids.filter(id => byId.has(id)).map(id => {
      const x = byId.get(id)!;
      const type = x.next_activity_at ? x.next_activity?.type ?? null : null;
      return {
        dealId: id, stageName: x.stage_name, stageType: x.stage_type, funnelName: x.funnel_name,
        nextActivityAt: x.next_activity_at ? new Date(x.next_activity_at).toISOString() : null,
        nextActivityType: type ? ACTIVITY_TYPE_LABELS[type] ?? type : null,
        nextActivityName: x.next_activity_at ? x.next_activity?.name ?? null : null,
      };
    });
    return NextResponse.json({ deals }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('[repeat-kanban deal-info]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Не удалось прочитать сделку' }, { status: 500 });
  }
}

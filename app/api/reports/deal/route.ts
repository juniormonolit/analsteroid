import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { analyticsDb } from '@/lib/db/clients';
import { loadManagerInfoMap, loadSourceMap } from '@/lib/marketing/sources';
import { getSessionScope, canSeeManager, scopeForbidden } from '@/lib/org/sessionScope';
import { dealActivitiesSql } from '@/lib/reports/dealActivitiesSource';

// Полная карточка сделки: все поля deals + товары (products jsonb) + справочные
// обогащения (менеджер из org, источник из marketing_sources).
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const id = req.nextUrl.searchParams.get('id');
  if (!id || !/^\d+$/.test(id)) {
    return NextResponse.json({ error: 'id (число) обязателен' }, { status: 400 });
  }

  const res = await analyticsDb().query(
    `SELECT
       d.deal_id, d.deal_name, d.amount, d.is_reserved,
       d.created_at, d.updated_at, d.reserved_at, d.confirmed_at,
       d.sold_at, d.delivered_at, d.lost_at,
       NULL::timestamptz AS expected_close_date,  -- нет в sa.deals; форму ответа сохраняем
       d.current_manager_id::text AS manager_id,
       d.lead_id, d.contact_id, d.company_id,
       d.source_id, d.products,
       -- только ДЛИНА снимка дел (для цифры на табе «Дела»); сам jsonb на клиент
       -- не отдаём — список грузит /api/reports/deal/activities лениво.
       jsonb_array_length(${dealActivitiesSql('d')}) AS activities_count,
       d.product_group_id, pg.name AS product_group_name,
       d.head_group_id, d.head_group_name,
       s.name AS stage_name,
       s.event_type AS stage_event_type,
       f.name AS funnel_name, f.is_repeat AS funnel_is_repeat
     FROM deals d
     LEFT JOIN stages s          ON s.id  = d.stage_id
     LEFT JOIN product_groups pg ON pg.id = d.product_group_id
     LEFT JOIN funnels f         ON f.id  = d.funnel_id
     WHERE d.deal_id = $1`,
    [Number(id)],
  );
  if (!res.rows.length) return NextResponse.json({ error: 'Сделка не найдена' }, { status: 404 });
  const deal = res.rows[0];

  // Аудит 09.09 (IDOR): карточка отдавалась по любому числовому deal_id. Сделка
  // видна, только если её текущий менеджер входит в срез сессии (lib/org/sessionScope.ts).
  // Карточка открывается из отчётов/карточек, которые уже режутся тем же срезом,
  // поэтому для UI ничего не меняется — закрывается только перебор id.
  const scope = await getSessionScope(session);
  if (!canSeeManager(scope, deal.manager_id)) return scopeForbidden('Эта сделка вам недоступна');

  // LTV-показатели карточки сделки (задача 1561, владелец приложения Серёга).
  // Клиент = contact_id сделки. «Продажа» — тот же предикат, что и в остальных
  // отчётных движках приложения (см. lib/metrics/sqlGen.ts genDealsExpr,
  // COWORK_DB_GUIDE.md): sold_at IS NOT NULL, сумма = amount. Индекс
  // idx_sa_deals_contact_sold_at (contact_id, sold_at) WHERE sold_at IS NOT NULL
  // уже существует — оба агрегата покрываются им без доп. миграций.
  // referenceDate — точка отсчёта для «Б. LTV от этой сделки»: дата продажи ЭТОЙ
  // сделки, если продана; иначе дата создания (сделка ещё не продана — «от этой
  // сделки» = что случится с клиентом дальше, начиная с момента появления заявки).
  const referenceDate: Date | null = deal.sold_at ?? deal.created_at;
  const ltvPromise = deal.contact_id
    ? analyticsDb().query<{ customer_ltv: string; deal_ltv: string }>(
        `SELECT
           COALESCE(SUM(amount), 0) AS customer_ltv,
           COALESCE(SUM(amount) FILTER (WHERE sold_at >= $2), 0) AS deal_ltv
         FROM deals
         WHERE contact_id = $1 AND sold_at IS NOT NULL`,
        [deal.contact_id, referenceDate],
      )
    : Promise.resolve(null);

  // Только COUNT (индекс idx_calls_deal_created_at, deal_id) — для лейбла таба
  // «Звонки N». Сам список звонков карточка догружает лениво при открытии таба
  // (features/reports/ui/DealCard.tsx, отдельный эндпоинт /api/reports/deal/calls) —
  // не тащим va.calls целиком на каждое открытие карточки.
  const callsCountPromise = analyticsDb().query<{ count: string }>('SELECT count(*) FROM va.calls WHERE deal_id = $1 AND failed_at_stage IS NULL', [Number(id)]);

  // Полная история переходов по стадиям (deal_events ведётся с 2026-04-03; для более
  // старых сделок список будет пустым — UI показывает подсказку).
  const historyPromise = analyticsDb().query<{
    event_at: string; stage_id: string; stage_name: string | null; event_type: string | null; manager_id: string | null;
  }>(
    `SELECT de.event_at, de.stage_id, s.name AS stage_name, s.event_type,
            de.manager_id::text AS manager_id
       FROM deal_events de
       LEFT JOIN stages s ON s.id = de.stage_id
      WHERE de.deal_id = $1
      ORDER BY de.event_at ASC`,
    [Number(id)],
  );

  const [callsCountRes, ltvRes, historyRes, mgrInfo, srcMap] = await Promise.all([
    callsCountPromise, ltvPromise, historyPromise, loadManagerInfoMap(), loadSourceMap(),
  ]);
  const callsCount = Number(callsCountRes.rows[0]?.count ?? 0);
  // Счётчик для лейбла таба «Дела» — дёшево, прямо из уже прочитанного jsonb
  // (сам список таб грузит лениво, см. /api/reports/deal/activities).
  const activitiesCount = Number(deal.activities_count ?? 0);
  const manager = deal.manager_id ? mgrInfo.get(deal.manager_id) ?? null : null;
  const source  = deal.source_id ? srcMap.get(deal.source_id) ?? null : null;
  const ltv = ltvRes && ltvRes.rows.length
    ? { customerLtv: Number(ltvRes.rows[0].customer_ltv), dealLtv: Number(ltvRes.rows[0].deal_ltv) }
    : null;

  const stageHistory = historyRes.rows.map(r => ({
    eventAt: r.event_at,
    stageId: r.stage_id,
    stageName: r.stage_name ?? r.stage_id,
    eventType: r.event_type,
    managerName: r.manager_id ? (mgrInfo.get(r.manager_id)?.name ?? `#${r.manager_id}`) : null,
  }));

  return NextResponse.json({ deal, manager, source, callsCount, activitiesCount, ltv, stageHistory });
}

import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { analyticsDb } from '@/lib/db/clients';
import { canEditKcGoodsMap } from '@/lib/reports/kcGoodsAccess';
import { invalidateKcGoodsMapCache } from '@/lib/reports/kcGoodsMarks';
import { clearRunCache } from '@/lib/reports/runCache';

// «Товары КЦ: соответствия» (миграция 325): категория КЦ (sa.product_groups) → группы товаров
// позиций (sa.head_groups) + необязательное уточнение по названию позиции. Читает и пишет тот же
// пул, что считает отчёты (analyticsDb: sa и public в одной БД monolitika) — таблица, которую
// видит метрика, гарантированно та же.

export interface KcGoodsMapPayload {
  categories: { id: string; name: string; deals: number }[];
  headGroups: { id: string; name: string }[];
  rows: { productGroupId: string; headGroupId: string; namePattern: string | null; source: string; updatedBy: string | null }[];
}

async function loadHeadGroups(): Promise<{ id: string; name: string }[]> {
  const db = analyticsDb();
  try {
    const r = await db.query<{ id: string; name: string }>(`SELECT id::text AS id, name FROM sa.head_groups ORDER BY name`);
    if (r.rows.length) return r.rows;
  } catch (e) {
    console.error('[kc-goods-map] sa.head_groups:', e instanceof Error ? e.message : e);
  }
  // Запасной путь — группы из позиций сделок последних 3 месяцев.
  const r = await db.query<{ id: string; name: string }>(
    `SELECT p->>'head_group_id' AS id, max(p->>'head_group_name') AS name
       FROM sa.deals d
       CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(d.products) = 'array' THEN d.products ELSE '[]'::jsonb END) p
      WHERE d.created_at >= now() - interval '3 months' AND p->>'head_group_id' ~ '^[0-9]+$'
      GROUP BY 1 ORDER BY 2`);
  return r.rows;
}

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!canEditKcGoodsMap(session)) return NextResponse.json({ error: 'Нет доступа' }, { status: 403 });
  const db = analyticsDb();
  try {
    const [cats, rows, headGroups] = await Promise.all([
      db.query<{ id: string; name: string; deals: number }>(
        `SELECT g.id::text AS id, g.name, COALESCE(c.n, 0)::int AS deals
           FROM sa.product_groups g
           LEFT JOIN (SELECT product_group_id, count(*) AS n FROM sa.deals
                       WHERE created_at >= now() - interval '12 months' GROUP BY 1) c ON c.product_group_id = g.id
          WHERE g.is_active = true
          ORDER BY COALESCE(c.n, 0) DESC, g.name`),
      db.query<{ pg: string; hg: string; pat: string | null; source: string; updated_by: string | null }>(
        `SELECT product_group_id::text AS pg, head_group_id::text AS hg, name_pattern AS pat, source, updated_by
           FROM public.kc_goods_map ORDER BY product_group_id, head_group_id, name_pattern NULLS FIRST`),
      loadHeadGroups(),
    ]);
    const body: KcGoodsMapPayload = {
      categories: cats.rows,
      headGroups,
      rows: rows.rows.map(r => ({ productGroupId: r.pg, headGroupId: r.hg, namePattern: r.pat, source: r.source, updatedBy: r.updated_by })),
    };
    return NextResponse.json(body);
  } catch (e) {
    if ((e as { code?: string }).code === '42P01') {
      return NextResponse.json({ error: 'Таблица соответствий ещё не создана (миграция 325).' }, { status: 503 });
    }
    throw e;
  }
}

const MAX_ROWS = 60;
const MAX_PATTERN = 500;

/** PUT { productGroupId, rows: [{ headGroupId, namePattern }] } — заменяет все строки категории. */
export async function PUT(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!canEditKcGoodsMap(session)) return NextResponse.json({ error: 'Нет доступа' }, { status: 403 });
  const body = await req.json().catch(() => null) as { productGroupId?: unknown; rows?: unknown } | null;
  const pg = String(body?.productGroupId ?? '');
  if (!/^\d{1,18}$/.test(pg)) return NextResponse.json({ error: 'productGroupId — число' }, { status: 400 });
  if (!Array.isArray(body?.rows) || body.rows.length > MAX_ROWS) {
    return NextResponse.json({ error: `rows — массив до ${MAX_ROWS} строк` }, { status: 400 });
  }
  const seen = new Set<string>();
  const rows: { hg: string; pat: string | null }[] = [];
  for (const raw of body.rows as { headGroupId?: unknown; namePattern?: unknown }[]) {
    const hg = String(raw?.headGroupId ?? '');
    if (!/^\d{1,18}$/.test(hg)) return NextResponse.json({ error: 'headGroupId — число' }, { status: 400 });
    const patRaw = typeof raw?.namePattern === 'string' ? raw.namePattern : '';
    // Нормализуем «а | б||в» → «а|б|в»: пустые части выкидываем, пустое уточнение = любая позиция группы.
    const pat = patRaw.split('|').map(s => s.trim()).filter(Boolean).join('|') || null;
    if (pat && pat.length > MAX_PATTERN) return NextResponse.json({ error: `Уточнение длиннее ${MAX_PATTERN} символов` }, { status: 400 });
    const key = `${hg}|${(pat ?? '').toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ hg, pat });
  }

  const client = await analyticsDb().connect();
  try {
    await client.query('BEGIN');
    // Существует ли категория — чтобы не плодить строки на мусорный id.
    const ok = await client.query(`SELECT 1 FROM sa.product_groups WHERE id = $1::bigint`, [pg]);
    if (!ok.rowCount) {
      await client.query('ROLLBACK');
      return NextResponse.json({ error: 'Нет такой категории КЦ' }, { status: 404 });
    }
    await client.query(`DELETE FROM public.kc_goods_map WHERE product_group_id = $1::bigint`, [pg]);
    if (rows.length) {
      await client.query(
        `INSERT INTO public.kc_goods_map (product_group_id, head_group_id, name_pattern, source, updated_at, updated_by)
         SELECT $1::bigint, x.hg::bigint, x.pat, 'manual', now(), $4
           FROM unnest($2::text[], $3::text[]) AS x(hg, pat)`,
        [pg, rows.map(r => r.hg), rows.map(r => r.pat), session.login],
      );
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  // Отметки разбивки и закэшированные отчёты считаются по старой таблице — сбрасываем.
  invalidateKcGoodsMapCache();
  clearRunCache();
  return NextResponse.json({ ok: true, saved: rows.length });
}

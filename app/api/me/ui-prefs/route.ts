import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { systemDb } from '@/lib/db/clients';
import { isDealColumnOrder } from '@/lib/reports/dealColumnOrder';

// Личные настройки интерфейса на аккаунте (users.ui_prefs, миграция 258). Владелец 29.10: «выбранный в канбане
// отдел должен сохраняться на аккаунте». Только свои (id из сессии). Ключи — белый список с проверкой значения;
// отдельный SELECT, как у table-scale: отсутствие колонки роняет только этот эндпоинт, не сессию.
const KEYS: Record<string, (v: unknown) => boolean> = {
  // Отделы канбана повторных: id подразделений (как в ?dept=), до 50.
  repeatKanbanDepts: v => Array.isArray(v) && v.length <= 50 && v.every(x => typeof x === 'string' && x.length > 0 && x.length < 80),
  // Период доски повторных (собрание 10.12): ключ HORIZONS (config.ts); по умолчанию (год) не храним.
  repeatKanbanHorizon: v => v === '2y' || v === 'all',
  // Чужие общие «свои колонки» «Сегодня», скрытые у себя (миграция 262): id колонок.
  hiddenTodayColumns: v => Array.isArray(v) && v.length <= 100 && v.every(x => Number.isInteger(x) && (x as number) > 0),
  // Избранное пунктов «Ещё» в основном меню (27.11): href разделов по порядку, без дублей.
  navFavorites: v => Array.isArray(v) && v.length <= 60 && new Set(v).size === v.length
    && v.every(x => typeof x === 'string' && /^\/[a-z0-9/_-]{1,80}$/.test(x)),
  // Порядок колонок списка сделок в отчётах (22.12): ключи lib/reports/dealFields.ts + 'kc_goods'.
  dealColumnsOrder: isDealColumnOrder,
  // «Свои колонки» доски Задачника (ТЗ 08.12 «единый канбан», этап 2): до 5 штук { id, name, filters } — условия
  // считаются на клиенте по уже загруженным задачам (features/tasker/ui/board/customColumns.tsx), сервер их не трактует.
  taskerColumns: v => Array.isArray(v) && v.length <= 5 && JSON.stringify(v).length <= 8000
    && v.every(x => !!x && typeof x === 'object' && !Array.isArray(x)
      && typeof (x as { id?: unknown }).id === 'string' && /^[a-z0-9-]{1,24}$/.test((x as { id: string }).id)
      && typeof (x as { name?: unknown }).name === 'string' && (x as { name: string }).name.trim().length >= 2 && (x as { name: string }).name.length <= 40
      && !!(x as { filters?: unknown }).filters && typeof (x as { filters: unknown }).filters === 'object' && !Array.isArray((x as { filters: unknown }).filters)),
};

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const r = await systemDb().query<{ ui_prefs: Record<string, unknown> | null }>(`SELECT ui_prefs FROM users WHERE id = $1`, [session.id])
    .catch(() => ({ rows: [] as { ui_prefs: Record<string, unknown> | null }[] }));
  return NextResponse.json({ prefs: r.rows[0]?.ui_prefs ?? {} }, { headers: { 'Cache-Control': 'no-store' } });
}

/** PATCH { key: value } — только известные ключи; null — удалить ключ. */
export async function PATCH(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: 'Некорректный запрос' }, { status: 400 });
  const set: Record<string, unknown> = {};
  const del: string[] = [];
  for (const [k, v] of Object.entries(body)) {
    if (!KEYS[k]) return NextResponse.json({ error: `Неизвестная настройка: ${k}` }, { status: 400 });
    if (v === null) del.push(k);
    else if (KEYS[k](v)) set[k] = v;
    else return NextResponse.json({ error: `Некорректное значение: ${k}` }, { status: 400 });
  }
  await systemDb().query(`UPDATE users SET ui_prefs = (ui_prefs || $2::jsonb) - $3::text[] WHERE id = $1`, [session.id, JSON.stringify(set), del]);
  return NextResponse.json({ ok: true });
}

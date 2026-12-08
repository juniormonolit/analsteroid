import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { analyticsDb } from '@/lib/db/clients';
import { dealFilterOptions, DEAL_FILTER_FIELDS, opsForField, STAGE_ENTERED_PRESETS, type DealFilterOption } from '@/lib/metrics/dealFilters';
import { loadSourceMap } from '@/lib/marketing/sources';

// Справочники считают частоты по всем сделкам (сортировка «самые частые сверху»,
// 07.12) — несколько проходов по sa.deals. Пикер открывают редко, данные
// меняются медленно: держим ответ 10 минут в памяти процесса.
let _cache: { at: number; options: Record<string, DealFilterOption[]> } | null = null;
const TTL = 10 * 60 * 1000;

// Справочники значений для «Фильтра сделок» (задача владельца 07.08): воронки,
// стадии, товарные группы, источники. Отдаём одним запросом — пикер открывается
// редко, но сразу со всеми полями, и клиенту не нужно знать, где что лежит.
//
// Гейта по правам нет намеренно: это те же справочники, что человек и так видит
// в самом отчёте (названия воронок/стадий/товарных групп), никаких данных о
// сделках или деньгах здесь нет. Сессия при этом обязательна.
export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  let options = _cache && Date.now() - _cache.at < TTL ? _cache.options : null;
  if (!options) {
    // Справочник маркетинга — в system-БД; не поднялся — покажем сырые коды, а не 500.
    const sourceNames = await loadSourceMap().catch(() => undefined);
    const client = await analyticsDb().connect();
    try {
      options = await dealFilterOptions(client, sourceNames);
    } finally {
      client.release();
    }
    _cache = { at: Date.now(), options };
  }
  // Каталог полей отдаём отсюда же — UI не дублирует список полей и операторов,
  // источник правды один (lib/metrics/dealFilters.ts).
  const fields = Object.entries(DEAL_FILTER_FIELDS).map(([key, def]) => ({
    key,
    label: def.label,
    // 'enum' = «есть справочник значений», а не «есть своё SQL-выражение»:
    // у «Суммы по товару» выражение своё, но вводится она числом (01.10.2026).
    kind: def.options ? 'enum' : def.kind,
    options: def.options ?? null,
    ops: opsForField(key),
  }));
  return NextResponse.json({
    fields,
    options: {
      ...options,
      client_kind: [{ value: 'b2b', label: 'ЮЛ (юрлица)' }, { value: 'b2c', label: 'ФЛ (частные лица)' }],
      stage_entered_presets: STAGE_ENTERED_PRESETS,
    },
  });
}

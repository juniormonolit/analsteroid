// «Дела на сегодня» менеджеров для автопостановки и очереди повторки (собрание 23.12, Коваленко: «если на сегодняшний
// день у него менее 20 сделок с делами на сегодня — 2-3 бы накидывал»).
//
// Считаем СДЕЛКИ (любой воронки, открытые), у которых ближайшее открытое дело — на сегодня или уже просрочено:
// просроченное тоже надо делать сегодня, и менеджеру с завалом добавлять нечего. Так же считает «Бронь на сегодня»
// в контроле РОПа. Источник и правила «что такое дело» — общие, lib/reports/nextActivity.ts.
import { analyticsDb } from '@/lib/db/clients';
import { nextActivityAtSql } from '@/lib/reports/nextActivity';

export const DUE_TODAY_SQL = `SELECT t.mgr, count(*)::text AS n FROM (
    SELECT d.current_manager_id::text AS mgr, ${nextActivityAtSql('d', 's')} AS next_at
      FROM sa.deals d JOIN sa.stages s ON s.id = d.stage_id
     WHERE s.stage_type NOT IN ('WON', 'LOSS') AND d.current_manager_id::text = ANY($1::text[])
  ) t
  WHERE t.next_at < (date_trunc('day', now() AT TIME ZONE 'Europe/Moscow') + interval '1 day') AT TIME ZONE 'Europe/Moscow'
  GROUP BY 1`;

/** Менеджер → сделок с делами на сегодня. null — не прочитали: вызывающий НЕ ставит задачи вслепую. */
export async function fetchDueToday(managerIds: string[]): Promise<Map<string, number> | null> {
  if (!managerIds.length) return new Map();
  try {
    const r = await analyticsDb().query<{ mgr: string; n: string }>(DUE_TODAY_SQL, [managerIds]);
    return new Map(r.rows.map(x => [x.mgr, Number(x.n)]));
  } catch (e) {
    console.warn('[repeat-auto] дела на сегодня:', e instanceof Error ? e.message : e);
    return null;
  }
}

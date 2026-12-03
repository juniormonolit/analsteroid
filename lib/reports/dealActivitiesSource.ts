// Откуда читать снимок открытых дел сделки (решение владельца 03.12 «Свой досинк дел»).
//
// Свежий снимок — public.deal_open_activities: его каждые 10 минут досинкивает
// lib/jobs/dealActivitiesSync.ts из Битрикса (изменённые дела + ставшие просроченными + ночная
// полная сверка). Фолбэк — sa.deals.activities от n8n: если строки нет или она старше 36 часов
// (досинк остановлен / ещё не прошёл), отчёты сами возвращаются к старому источнику.
// Формат элементов одинаковый: {activity_id, type, name, responsible_id, date_create, date_end}.
//
// Таблица живёт в той же БД monolitika, что и sa.deals, поэтому работает в запросах пула analyticsDb.

/** Окно свежести своего снимка: сверка суточная, 36 ч переживают одну пропущенную ночь. */
const FRESH = `interval '36 hours'`;

/**
 * SQL-выражение jsonb-массива открытых дел сделки. `d` — алиас sa.deals в запросе.
 * Всегда массив (не-массив и NULL → '[]'), так что jsonb_array_elements по нему безопасен.
 */
export function dealActivitiesSql(d = 'd'): string {
  return `(SELECT CASE WHEN jsonb_typeof(_a.v) = 'array' THEN _a.v ELSE '[]'::jsonb END FROM (SELECT COALESCE(
      (SELECT _o.activities FROM public.deal_open_activities _o
        WHERE _o.deal_id = ${d}.deal_id AND _o.synced_at > now() - ${FRESH}),
      ${d}.activities) AS v) _a)`;
}

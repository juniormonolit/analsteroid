// «Дело на» — дата ближайшего открытого дела по сделке (просьба РОПа 02.12:
// «добавь колонку на какую дату стоит дело у менеджера»).
//
// Источник — снимок ОТКРЫТЫХ дел/задач сделки: свой досинк public.deal_open_activities
// (каждые 10 мин) с фолбэком на sa.deals.activities — lib/reports/dealActivitiesSource.ts; тот же, что у метрик «Дела и задачи»
// (features/reports/engine/dealsActivities.ts) — определения намеренно те же:
//   • дело = элемент с type <> 'CRM_TASKS_TASK' (задачи модуля «Задачи» — не дела);
//   • срок = COALESCE(date_end, deadline) — переходная схема #5594; заглушка
//     '9999-12-31…' = «без срока», в минимум не идёт;
//   • закрытая сделка (stage_type WON/LOSS) — NULL: висящие на ней дела никто не
//     делает, и красная «просрочка» там была бы шумом (метрики режут так же).
// Скалярный подзапрос по уже прочитанной строке deals — без N+1 и без доп. похода
// в БД: jsonb разворачивается в памяти для каждой строки выборки (≤ 1000).
//
// `d` — алиас sa.deals, `s` — алиас sa.stages (LEFT JOIN по d.stage_id).

import { dealActivitiesSql } from '@/lib/reports/dealActivitiesSource';

export function nextActivityAtSql(d = 'd', s = 's'): string {
  return `CASE WHEN ${s}.stage_type IN ('WON', 'LOSS') THEN NULL ELSE (
        SELECT MIN(COALESCE(x->>'date_end', x->>'deadline')::timestamptz)
        FROM jsonb_array_elements(${dealActivitiesSql(d)}) x
        WHERE COALESCE(x->>'type', x->>'provider_id') IS DISTINCT FROM 'CRM_TASKS_TASK'
          AND COALESCE(x->>'date_end', x->>'deadline') IS NOT NULL
          AND COALESCE(x->>'date_end', x->>'deadline') NOT LIKE '9999-12-31%'
      ) END`;
}

// Что за дело стоит на эту дату — для подсказки (окно приёмки задачи повторки, 03.12:
// РОП «не хватает информации, на когда менеджер поставил дело»). Нарочно НЕ своё
// определение: берём текст nextActivityAtSql и меняем только агрегат MIN → «элемент с
// минимальным сроком», так источник снимка (n8n / досинк) и фильтры живут в одном месте.
// Отдаёт jsonb {type, name} или NULL (дела нет / сделка закрыта).
const NEXT_AT_AGG = `SELECT MIN(COALESCE(x->>'date_end', x->>'deadline')::timestamptz)`;
export function nextActivityKindSql(d = 'd', s = 's'): string {
  const base = nextActivityAtSql(d, s);
  if (!base.includes(NEXT_AT_AGG)) throw new Error('nextActivityKindSql: агрегат nextActivityAtSql изменился — обнови NEXT_AT_AGG');
  return base.replace(NEXT_AT_AGG, `SELECT (array_agg(jsonb_build_object(
          'type', COALESCE(x->>'type', x->>'provider_id'), 'name', NULLIF(btrim(x->>'name'), ''))
          ORDER BY COALESCE(x->>'date_end', x->>'deadline')::timestamptz, x->>'activity_id'))[1]`);
}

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

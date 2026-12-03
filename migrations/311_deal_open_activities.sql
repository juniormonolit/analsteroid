-- 311: свой досинк открытых дел сделок из Битрикса (решение владельца 03.12: «Свой досинк дел»).
-- БД: monolitika (systemDb; там же схема sa), накатывать под владельцем схемы (monolitik). Идемпотентна.
--
-- Зачем: снимок sa.deals.activities (его пишет n8n) обновляется только при изменении САМОЙ сделки —
-- закрытое/перенесённое/удалённое дело без правки сделки висит в снимке со старой датой → ложные
-- просрочки в «Делах и задачах» и в колонке «Дело на» (Куртиков, 2041, 03.12).
-- Пишем НЕ в sa.deals (вариант Б, обоснование — WORKLOG 03.12): отдельная узкая таблица, читатели берут
-- её с фолбэком на sa.deals.activities, если строки нет или она старше 36 ч (досинк умер → откат к n8n сам).
-- Движок: lib/jobs/dealActivitiesSync.ts, расписание — instrumentation.ts (ключ activitiesSync в BACKGROUND_JOBS_ALLOW).
-- Откат: DROP TABLE public.deal_open_activities; (читатели переживают только после отката кода — сначала код.)

CREATE TABLE IF NOT EXISTS public.deal_open_activities (
  deal_id     bigint      PRIMARY KEY,
  -- Тот же формат, что у sa.deals.activities: [{activity_id, type, name, responsible_id, date_create, date_end}],
  -- только открытые (COMPLETED=N), сортировка по activity_id. '[]' = открытых дел нет (это тоже знание).
  activities  jsonb       NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(activities) = 'array'),
  synced_at   timestamptz NOT NULL DEFAULT now(),
  -- Кто записал последним: tick (изменённые дела), overdue (перепроверка ставших просроченными), sweep (ночная сверка).
  via         text        NOT NULL DEFAULT 'tick' CHECK (via IN ('tick', 'overdue', 'sweep'))
);
CREATE INDEX IF NOT EXISTS deal_open_activities_synced_idx ON public.deal_open_activities (synced_at);

-- Гранты роли приложения — как у repeat_kanban_events (приём 295/310) + SELECT тем, кто читает sa.deals
-- (пул analyticsDb ходит под SA_PG_USER — читатели снимка джойнят таблицу оттуда).
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT grantee, string_agg(privilege_type, ',') AS privs FROM (
      SELECT grantee::text, privilege_type::text FROM information_schema.role_table_grants
       WHERE table_name = 'repeat_kanban_events' AND table_schema = 'public'
      UNION ALL
      SELECT tableowner::text, 'OWNER' FROM pg_tables WHERE tablename = 'repeat_kanban_events' AND schemaname = 'public'
    ) x
     WHERE grantee <> current_user AND grantee <> 'PUBLIC'
     GROUP BY grantee
  LOOP
    IF r.privs LIKE '%INSERT%' OR r.privs LIKE '%OWNER%' THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.deal_open_activities TO %I', r.grantee);
    ELSE
      EXECUTE format('GRANT SELECT ON public.deal_open_activities TO %I', r.grantee);
    END IF;
    RAISE NOTICE 'grants → % (на repeat_kanban_events: %)', r.grantee, r.privs;
  END LOOP;
  FOR r IN
    SELECT DISTINCT grantee::text AS grantee FROM information_schema.role_table_grants
     WHERE table_schema = 'sa' AND table_name = 'deals' AND privilege_type = 'SELECT'
       AND grantee <> current_user AND grantee <> 'PUBLIC'
  LOOP
    EXECUTE format('GRANT SELECT ON public.deal_open_activities TO %I', r.grantee);
    RAISE NOTICE 'select → % (читает sa.deals)', r.grantee;
  END LOOP;
END $$;

-- 336: «Мои задачи» (/my, MY_TASKS_SPEC.md, MVP-1, 21.12) — своя полная синхронизация задач Битрикса.
-- БД: monolitika (systemDb). Накат — под monolitik; гранты роли приложения — по образцу 311. Идемпотентна.
--
-- Источники (21.12, по указанию оркестратора): события исходящего вебхука Битрикса (app/api/bitrix/task-events — общий
-- приёмник с канбаном логистов) → features/my-tasks/engine/events.ts почти в реальном времени; страховка — догон из
-- sa.bitrix_task_payload_raw, опрос по CHANGED_DATE раз в 12 мин и управляемая сверка (ключи my_tasks_sync_state,
-- см. MY_TASKS_SPEC.md «Синхронизация»).
--
-- Зачем своя таблица, а не sa.bitrix_task_current (копия Roan): в копии нет соисполнителей и наблюдателей (сверка 15.12,
-- liveParticipants.ts), нет истории сроков, копия вставала на недели. Решение владельца №1 (21.12): все задачи всех
-- сотрудников, все роли. Пишут только engine/events.ts и lib/jobs/myTasksSync.ts (ключ myTasksSync в BACKGROUND_JOBS_ALLOW).
-- Описание задачи НЕ храним (там бывают ПДн клиентов) — карточка читает его из Битрикса живьём.
--
-- Порядок выкатки: миграция → код → BACKGROUND_JOBS_ALLOW=…,myTasksSync → systemctl restart monolitika.
-- До миграции код живёт: раздел читает копию sa.bitrix_task_current (только исполнитель и постановщик) с плашкой.
-- Откат: DROP TABLE public.my_tasks_deadline_log, public.my_tasks_bx, public.my_tasks_sync_state;
--        UPDATE roles SET permissions = array_remove(permissions, 'section.my_tasks');

CREATE TABLE IF NOT EXISTS public.my_tasks_bx (
  task_id          bigint      PRIMARY KEY,
  title            text        NOT NULL DEFAULT '',
  -- Статус Битрикса: 1 новая, 2 ждёт выполнения, 3 выполняется, 4 ждёт контроля, 5 завершена, 6 отложена, 7 отклонена.
  status           smallint    NOT NULL,
  group_id         integer,
  group_name       text,
  responsible_id   integer,
  responsible_name text,
  created_by       integer,
  creator_name     text,
  accomplices      integer[]   NOT NULL DEFAULT '{}',
  auditors         integer[]   NOT NULL DEFAULT '{}',
  deadline_at      timestamptz,
  created_at       timestamptz,
  changed_at       timestamptz,
  changed_by       integer,
  closed_at        timestamptz,
  -- 0 низкий, 1 обычный, 2 высокий («важная»).
  priority         smallint    NOT NULL DEFAULT 1,
  task_control     boolean     NOT NULL DEFAULT false,
  deal_id          bigint,
  -- Переносы срока, замеченные синком (журнал — my_tasks_deadline_log); by_executor — сделанные исполнителем
  -- (решение владельца №3: исполнителю не больше 2, переносы видит РОП).
  deadline_moves   integer     NOT NULL DEFAULT 0,
  deadline_moves_by_executor integer NOT NULL DEFAULT 0,
  -- Исходный срок — первый, что увидел синк (у задач до первой заливки — срок на момент заливки).
  deadline_first   timestamptz,
  -- Последний комментарий (событие ONTASKCOMMENTADD, без запроса в REST) — «движение» задачи наравне с changed_at.
  last_comment_at  timestamptz,
  is_deleted       boolean     NOT NULL DEFAULT false,
  synced_at        timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.my_tasks_bx ADD COLUMN IF NOT EXISTS last_comment_at timestamptz; -- если таблица создана ранней версией 336
CREATE INDEX IF NOT EXISTS my_tasks_bx_resp_idx    ON public.my_tasks_bx (responsible_id) WHERE NOT is_deleted;
CREATE INDEX IF NOT EXISTS my_tasks_bx_creator_idx ON public.my_tasks_bx (created_by) WHERE NOT is_deleted;
CREATE INDEX IF NOT EXISTS my_tasks_bx_acc_idx     ON public.my_tasks_bx USING gin (accomplices);
CREATE INDEX IF NOT EXISTS my_tasks_bx_aud_idx     ON public.my_tasks_bx USING gin (auditors);
CREATE INDEX IF NOT EXISTS my_tasks_bx_open_idx    ON public.my_tasks_bx (deadline_at) WHERE NOT is_deleted AND status IN (1, 2, 3, 4, 6);
CREATE INDEX IF NOT EXISTS my_tasks_bx_changed_idx ON public.my_tasks_bx (changed_at);

CREATE TABLE IF NOT EXISTS public.my_tasks_deadline_log (
  id            bigserial   PRIMARY KEY,
  task_id       bigint      NOT NULL,
  old_deadline  timestamptz,
  new_deadline  timestamptz,
  -- Кто менял задачу последним (CHANGED_BY Битрикса) — приближение «кто перенёс»: список не отдаёт автора поля.
  changed_by    integer,
  responsible_id integer,
  by_executor   boolean     NOT NULL DEFAULT false,
  seen_at       timestamptz NOT NULL DEFAULT now(),
  changed_at    timestamptz
);
CREATE INDEX IF NOT EXISTS my_tasks_deadline_log_task_idx ON public.my_tasks_deadline_log (task_id);
CREATE INDEX IF NOT EXISTS my_tasks_deadline_log_resp_idx ON public.my_tasks_deadline_log (responsible_id, seen_at);

-- Состояние синка: водяной знак CHANGED_DATE, отметка догона payload_raw, последний тик и сверка (сторож отставания),
-- и РУЧНОЕ управление сверкой: sweep_mode (off | run | nightly; нет строки = off), sweep_cursor, sweep_to, sweep_from,
-- sweep_batches_per_tick. Меняется UPDATE/INSERT руками — приложение подхватит на следующем тике.
CREATE TABLE IF NOT EXISTS public.my_tasks_sync_state (
  key        text        PRIMARY KEY,
  value      text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

DO $$
DECLARE r record; t text;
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
    FOREACH t IN ARRAY ARRAY['my_tasks_bx', 'my_tasks_deadline_log', 'my_tasks_sync_state'] LOOP
      IF r.privs LIKE '%INSERT%' OR r.privs LIKE '%OWNER%' THEN
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO %I', t, r.grantee);
      ELSE
        EXECUTE format('GRANT SELECT ON public.%I TO %I', t, r.grantee);
      END IF;
    END LOOP;
    IF r.privs LIKE '%INSERT%' OR r.privs LIKE '%OWNER%' THEN
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE public.my_tasks_deadline_log_id_seq TO %I', r.grantee);
    END IF;
    RAISE NOTICE 'grants → % (на repeat_kanban_events: %)', r.grantee, r.privs;
  END LOOP;
END $$;

-- Право раздела: каждому сотруднику продаж и логистики (концепция: «личный вход каждого сотрудника»).
UPDATE roles
   SET permissions = (SELECT ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['section.my_tasks'])))
 WHERE name IN ('МОП', 'РОП', 'Директор', 'Логист')
   AND NOT (permissions @> ARRAY['section.my_tasks']);

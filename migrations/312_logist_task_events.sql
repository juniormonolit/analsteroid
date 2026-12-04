-- 312: журнал переходов задач запросов логистам (канбан логистов v2, спека LOGIST_REQUESTS_SPEC «v2 (04.12)»).
-- БД: monolitika (systemDb; там же схема sa), накатывать под владельцем схемы (monolitik). Идемпотентна.
--
-- Зачем: истории статусов задач у нас нет (sa.bitrix_task_current — только текущее состояние), а циклы и SLA
-- (методика Пульта снабжения: ответ = переход в 4/5, возобновление = новый цикл, рабочее время 9–18 МСК)
-- считаются по переходам. Источники: наш исходящий вебхук Битрикса (/api/bitrix/task-events), запасной поток
-- sa.bitrix_task_payload_raw (дозаливка + подхват новых строк), страховочный опрос открытых задач, наши действия.
-- Только ID, статусы, люди и время: названия/описания задач НЕ храним (там адреса и телефоны клиентов).
-- Статус задачи как «правду» не храним — это журнал наблюдённых переходов; текущий статус читается из Битрикса.
-- Код: features/logist-kanban/engine/events/*.
-- Откат: DROP TABLE logist_task_events, logist_task_chat, logist_task_event_cursor; (сначала код.)

CREATE TABLE IF NOT EXISTS logist_task_events (
  id               bigserial   PRIMARY KEY,
  task_id          bigint      NOT NULL,
  group_id         integer,                         -- проект Битрикса (logist_queues.group_id) на момент события
  at               timestamptz NOT NULL,            -- момент перехода (STATUS_CHANGED_DATE / CHANGED_DATE / приход)
  status_from      smallint,                        -- NULL — задача увидена впервые; 0 — была открыта, точный статус неизвестен (мета-статус)
  status_to        smallint,
  responsible_from bigint,
  responsible_to   bigint,
  changed_by       bigint,                          -- кто изменил (Битрикс ID), если известно
  source           text        NOT NULL CHECK (source IN ('webhook', 'payload_raw', 'poll', 'action')),
  source_ref       bigint,                          -- payload_raw: id строки sa.bitrix_task_payload_raw
  event            text,                            -- ONTASKADD / ONTASKUPDATE / ONTASKCOMMENTADD / poll / действие канбана
  received_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS logist_task_events_src_uq ON logist_task_events (source, source_ref) WHERE source_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS logist_task_events_task_idx ON logist_task_events (task_id, at, id);
CREATE INDEX IF NOT EXISTS logist_task_events_group_idx ON logist_task_events (group_id, at);

-- Чат задачи: кто писал последним (флаг «менеджер ответил / логист ответил») и когда — для доски и уведомлений.
-- Сообщение в чате даёт событие ~1 из 10, поэтому заполняется опросом (не чаще раза в 30 мин на открытую задачу)
-- и по ONTASKCOMMENTADD. Тексты сообщений не храним.
CREATE TABLE IF NOT EXISTS logist_task_chat (
  task_id            bigint      PRIMARY KEY,
  group_id           integer,
  chat_id            bigint,                        -- NULL при chat_resolved — у задачи нет чата
  chat_resolved      boolean     NOT NULL DEFAULT false,
  last_message_at    timestamptz,                   -- последнее сообщение человека (системные — author 0 — не в счёт)
  last_author_id     bigint,
  last_author_role   text        CHECK (last_author_role IN ('manager', 'logist', 'other')),
  last_manager_at    timestamptz,                   -- последнее сообщение постановщика (менеджера)
  last_logist_at     timestamptz,                   -- последнее сообщение исполнителя (логиста)
  manager_answered   boolean     NOT NULL DEFAULT false, -- последним писал менеджер (мяч у логиста)
  logist_answered    boolean     NOT NULL DEFAULT false, -- последним писал логист (мяч у менеджера)
  checked_at         timestamptz,                   -- когда последний раз читали чат из Битрикса
  status_checked_at  timestamptz,                   -- когда последний раз сверяли статус опросом
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS logist_task_chat_checked_idx ON logist_task_chat (checked_at);

-- Курсоры фоновых источников (payload_raw: последний обработанный id).
CREATE TABLE IF NOT EXISTS logist_task_event_cursor (
  name        text        PRIMARY KEY,
  last_id     bigint      NOT NULL DEFAULT 0,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Гранты роли приложения — приём 311: те же, что у repeat_kanban_events.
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
    FOREACH t IN ARRAY ARRAY['logist_task_events', 'logist_task_chat', 'logist_task_event_cursor'] LOOP
      IF r.privs LIKE '%INSERT%' OR r.privs LIKE '%OWNER%' THEN
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO %I', t, r.grantee);
      ELSE
        EXECUTE format('GRANT SELECT ON public.%I TO %I', t, r.grantee);
      END IF;
    END LOOP;
    IF r.privs LIKE '%INSERT%' OR r.privs LIKE '%OWNER%' THEN
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE public.logist_task_events_id_seq TO %I', r.grantee);
    END IF;
    RAISE NOTICE 'grants → % (на repeat_kanban_events: %)', r.grantee, r.privs;
  END LOOP;
END $$;

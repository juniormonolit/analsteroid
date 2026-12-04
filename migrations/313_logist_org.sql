-- 313: оргструктура логистики для канбана запросов логистам v2 (спека LOGIST_REQUESTS_SPEC.md «v2 (04.12)», п. 5).
-- «Каждый видит только свои задачи, руководители — задачи подчинённых; отдельная оргструктура в настройках по логистам,
-- проектам и руководителям логистов; посев из Битрикса, но руками можно настраивать, кто что видит» (владелец, 04.12).
--
-- Модель — связи «субъект → объект» из двух источников:
--   source = 'bitrix'  — посев (отделы поддерева «Отдел снабжения» + участники 29 проектов снабжения); пересобирается
--                        целиком при каждом посеве, руками не правится;
--   source = 'manual'  — ручные правки поверх посева: grant (дать) или deny (снять). Ручное ГЛАВНЕЕ: deny перекрывает
--                        посев и переживает следующий посев; grant добавляет то, чего в Битриксе нет.
-- Виды связей (kind):
--   role    — object = 'logist' | 'lead' (руководитель логистов) | 'head' (руководитель логистики целиком → видит всё)
--             | '*' (только manual deny: исключить человека из оргструктуры целиком);
--   project — object = group_id проекта Битрикса (logist_queues.group_id): задачи проекта видны;
--   logist  — object = bitrix id подчинённого: руководитель видит его задачи (и его проекты).
-- Справочник людей (имя/должность/отделы) — для экрана и поиска; видимость считается только по связям.
-- БД: monolitika (systemDb). Накат — под monolitik; гранты роли приложения — по образцу 267.
-- Идемпотентна: CREATE … IF NOT EXISTS, повторный прогон ничего не ломает.
-- Откат (ручные правки пропадут): DROP TABLE logist_org_log, logist_org_links, logist_org_people, logist_org_meta;

CREATE TABLE IF NOT EXISTS logist_org_people (
  bitrix_id      text PRIMARY KEY,
  name           text,
  work_position  text,
  active         boolean NOT NULL DEFAULT true,
  dept_names     text[] NOT NULL DEFAULT '{}',   -- отделы Битрикса (для экрана: «ЛОГ Московский филиал ОС / мск_Кирпич»)
  in_supply_dept boolean NOT NULL DEFAULT false, -- состоит в поддереве «Отдел снабжения» (иначе — только участник проекта)
  synced_at      timestamptz,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS logist_org_links (
  source             text NOT NULL CHECK (source IN ('bitrix', 'manual')),
  kind               text NOT NULL CHECK (kind IN ('role', 'project', 'logist')),
  subject_bitrix_id  text NOT NULL,
  object             text NOT NULL,
  effect             text NOT NULL DEFAULT 'grant' CHECK (effect IN ('grant', 'deny')),
  reason             text,                -- посев: откуда связь («отдел …», «участник проекта»); ручное: комментарий
  created_by         text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source, kind, subject_bitrix_id, object),
  CHECK (source = 'manual' OR effect = 'grant'),
  CHECK (object <> '*' OR (kind = 'role' AND effect = 'deny'))
);
CREATE INDEX IF NOT EXISTS logist_org_links_subject_idx ON logist_org_links (subject_bitrix_id);

-- Служебное: итог последнего посева (когда, кто, статистика, расхождения, ошибка).
CREATE TABLE IF NOT EXISTS logist_org_meta (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Журнал ручных правок (кто, когда, что дал/снял) — только добавление.
CREATE TABLE IF NOT EXISTS logist_org_log (
  id          bigserial PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  by_login    text,
  action      text NOT NULL,           -- grant | deny | clear | seed
  payload     jsonb NOT NULL DEFAULT '{}'::jsonb
);

-- ── гранты роли приложения (как в 267: ищем роль по правам на repeat_kanban_events) ─────────
DO $$
DECLARE
  r record;
  rw_tables text[] := ARRAY['logist_org_people', 'logist_org_links', 'logist_org_meta'];
  t text;
BEGIN
  FOR r IN
    SELECT grantee, string_agg(privilege_type, ', ') AS privs FROM (
      SELECT grantee::text, privilege_type::text FROM information_schema.role_table_grants
       WHERE table_name = 'repeat_kanban_events' AND table_schema = current_schema()
      UNION ALL
      SELECT tableowner::text, 'OWNER' FROM pg_tables WHERE tablename = 'repeat_kanban_events' AND schemaname = current_schema()
    ) x
     WHERE grantee <> current_user AND grantee <> 'PUBLIC'
     GROUP BY grantee
  LOOP
    IF r.privs LIKE '%INSERT%' OR r.privs LIKE '%OWNER%' THEN
      FOREACH t IN ARRAY rw_tables LOOP
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO %I', t, r.grantee);
      END LOOP;
      -- журнал — только чтение и добавление
      EXECUTE format('GRANT SELECT, INSERT ON logist_org_log TO %I', r.grantee);
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE logist_org_log_id_seq TO %I', r.grantee);
    ELSE
      FOREACH t IN ARRAY rw_tables || ARRAY['logist_org_log'] LOOP
        EXECUTE format('GRANT SELECT ON %I TO %I', t, r.grantee);
      END LOOP;
    END IF;
    RAISE NOTICE 'grants → % (на repeat_kanban_events: %)', r.grantee, r.privs;
  END LOOP;
END $$;

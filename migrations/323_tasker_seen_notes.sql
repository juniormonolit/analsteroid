-- 323: Задачник на общем канбане (ТЗ 08.12 «единый канбан», этап 2) — «новое / просмотрено» и заметка на карточке,
--   как у канбана больших чеков (294 big_task_seen, 293 big_task_notes), но по id задачи Задачника (tasker_tasks.id):
--   у задачи, ещё не ушедшей в Битрикс, id Битрикса нет.
--   tasker_task_seen  — когда пользователь Монолитики последний раз открывал задачу (task_id = 0 — точка отсчёта
--                       пользователя: первое открытие доски после включения, чтобы не загорелась вся доска).
--   tasker_task_notes — заметка к карточке (одна на задачу, видна всем, кто видит задачу; в Битрикс не уходит).
-- БД: monolitika (systemDb), накат — под monolitik. Идемпотентна.
-- Откат: DROP TABLE tasker_task_seen, tasker_task_notes;

CREATE TABLE IF NOT EXISTS tasker_task_seen (
  user_id  text NOT NULL,
  task_id  bigint NOT NULL,
  seen_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, task_id)
);

CREATE TABLE IF NOT EXISTS tasker_task_notes (
  task_id     bigint PRIMARY KEY,
  text        text NOT NULL,
  author_id   text,
  author_name text,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- ── Гранты роли приложения (как 294: копируем с repeat_kanban_events) ─────
DO $$
DECLARE r record; t text;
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
    FOREACH t IN ARRAY ARRAY['tasker_task_seen', 'tasker_task_notes'] LOOP
      IF r.privs LIKE '%INSERT%' OR r.privs LIKE '%OWNER%' THEN
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO %I', t, r.grantee);
      ELSE
        EXECUTE format('GRANT SELECT ON %I TO %I', t, r.grantee);
      END IF;
    END LOOP;
    RAISE NOTICE 'grants → % (на repeat_kanban_events: %)', r.grantee, r.privs;
  END LOOP;
END $$;

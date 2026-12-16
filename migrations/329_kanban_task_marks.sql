-- 329: «Недавние» и «Избранное» окон задач канбанов (16.12, владелец: «история последних открытых задач и избранное,
-- сворачиваемое»). Доски — большие чеки ('big') и повторные ('repeat'). Хранится на сервере по пользователю, чтобы с
-- телефона и ПК было одно и то же. Только свои записи (user_id = сессия) — features/kanban-marks/engine/repo.ts.
-- opened_at — когда последний раз открывал окно (null — только избранное); favorite_at — в избранном с (null — нет).
-- title — заголовок, который пользователь видел в шапке окна (для строки, когда карточки уже нет на доске).
-- История обрезается до 50 на доску кодом; избранное не обрезается.

CREATE TABLE IF NOT EXISTS kanban_task_marks (
  user_id     uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  board       text        NOT NULL CHECK (board IN ('big', 'repeat')),
  task_id     bigint      NOT NULL CHECK (task_id > 0),
  title       text,
  opened_at   timestamptz,
  favorite_at timestamptz,
  PRIMARY KEY (user_id, board, task_id),
  CHECK (opened_at IS NOT NULL OR favorite_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS kanban_task_marks_opened ON kanban_task_marks (user_id, board, opened_at DESC);

-- ── Гранты роли приложения (как 327: копируем с repeat_kanban_events) ─────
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
    FOREACH t IN ARRAY ARRAY['kanban_task_marks'] LOOP
      IF r.privs LIKE '%INSERT%' OR r.privs LIKE '%OWNER%' THEN
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO %I', t, r.grantee);
      ELSE
        EXECUTE format('GRANT SELECT ON %I TO %I', t, r.grantee);
      END IF;
    END LOOP;
    RAISE NOTICE 'grants → % (на repeat_kanban_events: %)', r.grantee, r.privs;
  END LOOP;
END $$;

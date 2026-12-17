-- 332: Журнал «до» для формы «Ответить на запрос» (канбан логиста, features/logist-kanban/engine/answer/backup.ts).
-- Правка владельца 17.12 после задачи 188861: автоподстановка заменила 6 реальных строк сделки 288422 похожими
-- номенклатурами, прежние строки нигде не сохранились. Теперь перед КАЖДЫМ crm.deal.productrows.set из формы прежние
-- строки сделки (как их отдал crm.deal.productrows.get) и то, что записываем, кладутся сюда. Не записалось (и в Redis
-- тоже) — товары сделки не трогаем. Откат: взять rows_before и записать crm.deal.productrows.set руками.
--
-- БД: system (monolitika), накатывать под monolitik. Идемпотентна (IF NOT EXISTS).
-- ПОРЯДОК ВЫКАТКИ: миграция, потом код (без таблицы журнал уходит в Redis на 180 дней + строка в app.log).
-- Откат миграции: DROP TABLE logist_answer_rows_backup;

BEGIN;

CREATE TABLE IF NOT EXISTS logist_answer_rows_backup (
  id           bigserial PRIMARY KEY,
  task_id      bigint NOT NULL,
  deal_id      bigint NOT NULL,
  author_id    text,
  author_name  text,
  rows_before  jsonb NOT NULL,
  rows_after   jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS logist_answer_rows_backup_deal_idx ON logist_answer_rows_backup (deal_id, created_at DESC);
CREATE INDEX IF NOT EXISTS logist_answer_rows_backup_task_idx ON logist_answer_rows_backup (task_id, created_at DESC);

COMMENT ON TABLE logist_answer_rows_backup IS 'Форма «Ответить на запрос» (332): товары сделки до и после crm.deal.productrows.set — для отката.';

-- Права роли приложения: как у repeat_kanban_events (тот же способ, что в 314/326) + JanCloude.
DO $$
DECLARE r record;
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
      EXECUTE format('GRANT SELECT, INSERT ON logist_answer_rows_backup TO %I', r.grantee);
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE logist_answer_rows_backup_id_seq TO %I', r.grantee);
    ELSE
      EXECUTE format('GRANT SELECT ON logist_answer_rows_backup TO %I', r.grantee);
    END IF;
    RAISE NOTICE 'grants → % (на repeat_kanban_events: %)', r.grantee, r.privs;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'JanCloude') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON logist_answer_rows_backup TO "JanCloude";
    GRANT USAGE, SELECT ON SEQUENCE logist_answer_rows_backup_id_seq TO "JanCloude";
  END IF;
END $$;

COMMIT;

SELECT count(*) AS backups FROM logist_answer_rows_backup;

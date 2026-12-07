-- 316: Задачник — собрание 03.12 (ai_docs/fresh_docs/tz/2026-12-03_tasker.md).
--  п.1  Закрытие только после приёмки: tasker_tasks.task_control — задача создана в Битриксе с TASK_CONTROL='Y'
--       (исполнитель завершает → 4 «ждёт контроля» → постановщик/РОП/директор «Принять» или «Вернуть»).
--       Задачи по сделке с 02.12 создавались с контролем — помечаем их; задачи по сделке до 02.12 переводит на контроль
--       разовый скрипт scripts/tasker-control-backfill.ts (он же ставит task_control = true по факту).
--  п.3  Переносы срока: deadline_initial — срок при постановке (для плашки «перенесён на +N дн.»);
--       tasker_deadline_changes — журнал переносов (из Монолитики — с автором; замеченные синком Битрикса — source='bitrix',
--       автор подтягивается из истории задачи Битрикса tasks.task.history.list). Читает и «Большой брат» (событие «перенёс срок»).
-- БД: monolitika (systemDb). Накат — под monolitik; гранты — по образцу 305 (как у repeat_kanban_events) + JanCloude. Идемпотентна.
-- Откат: DROP TABLE tasker_deadline_changes; ALTER TABLE tasker_tasks DROP COLUMN task_control, DROP COLUMN deadline_initial;

ALTER TABLE tasker_tasks ADD COLUMN IF NOT EXISTS task_control boolean NOT NULL DEFAULT false;
ALTER TABLE tasker_tasks ADD COLUMN IF NOT EXISTS deadline_initial timestamptz;

-- Задачи по сделке, созданные после правки 02.12 (dealTasks.ts: TASK_CONTROL='Y').
UPDATE tasker_tasks SET task_control = true
 WHERE kind = 'deal' AND NOT task_control AND created_at >= '2026-12-02T00:00:00+03:00';
-- Исходный срок старых задач неизвестен — берём текущий (переносы до 03.12 подтянет скрипт из истории Битрикса).
UPDATE tasker_tasks SET deadline_initial = deadline WHERE deadline_initial IS NULL;

CREATE TABLE IF NOT EXISTS tasker_deadline_changes (
  id                  bigserial PRIMARY KEY,
  task_id             bigint      NOT NULL,          -- tasker_tasks.id
  old_deadline        timestamptz,
  new_deadline        timestamptz NOT NULL,
  changed_by_bitrix_id text,                         -- NULL — не знаем (синк заметил, история Битрикса недоступна)
  changed_by_name     text,
  source              text        NOT NULL,          -- 'monolitika' | 'review' (возврат с новым сроком) | 'bitrix'
  bitrix_history_id   bigint,                        -- id записи tasks.task.history.list — без дублей при повторном чтении
  changed_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tasker_deadline_changes_task ON tasker_deadline_changes (task_id, changed_at);
CREATE INDEX IF NOT EXISTS tasker_deadline_changes_at ON tasker_deadline_changes (changed_at);
CREATE UNIQUE INDEX IF NOT EXISTS tasker_deadline_changes_bx ON tasker_deadline_changes (task_id, bitrix_history_id)
  WHERE bitrix_history_id IS NOT NULL;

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
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON tasker_deadline_changes TO %I', r.grantee);
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE tasker_deadline_changes_id_seq TO %I', r.grantee);
    ELSE
      EXECUTE format('GRANT SELECT ON tasker_deadline_changes TO %I', r.grantee);
    END IF;
    RAISE NOTICE 'grants → % (на repeat_kanban_events: %)', r.grantee, r.privs;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'JanCloude') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON tasker_deadline_changes TO "JanCloude";
    GRANT USAGE, SELECT ON SEQUENCE tasker_deadline_changes_id_seq TO "JanCloude";
  END IF;
END $$;

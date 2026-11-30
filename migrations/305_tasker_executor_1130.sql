-- 305: Задачник — правки собрания 30.11 (ai_docs/fresh_docs/tz/2026-11-30_tasker.md).
--  п.2  Порог отчёта при закрытии задачи — tasker_settings 'done_note' {min_chars: 200} (правится в «Задачник → Шаблоны»).
--  п.3  Напоминания исполнителю (РОП/тренер) ботом «Аналитик»: «когда возьмёшь в работу?» на следующий день после
--       постановки, утренний список «сегодня с кем работа», «сегодня срок» по незакрытым. Журнал «что уже отправили» —
--       tasker_executor_notices (одна строка на задачу × вид × день; для дневного списка task_id = 0).
--       Функция бота tasker_executor_notify — включена (пишет только исполнителю задачи); выключить — «Настройки → Боты».
--  п.5  Режим календаря: tasker_settings 'calendar' {mode: 'personal' | 'meeting'}. personal — событие в календарь
--       каждого участника отдельно, без приглашения (нет кнопок «Подтвердить / Отказаться»), таблица копий — 306.
-- БД: monolitika (systemDb). Накат — под monolitik; гранты новой таблице — по образцу 302 + явно JanCloude. Идемпотентна.
-- Откат: DROP TABLE tasker_executor_notices; DELETE FROM tasker_settings WHERE key IN ('done_note', 'calendar');
--        DELETE FROM bot_channels WHERE key = 'tasker_executor_notify';

CREATE TABLE IF NOT EXISTS tasker_executor_notices (
  task_id           bigint NOT NULL,             -- tasker_tasks.id; 0 — дневной список «сегодня с кем работа»
  kind              text NOT NULL,               -- 'unplanned' | 'today_list' | 'due_today'
  day               date NOT NULL,               -- день МСК, за который отправлено
  executor_bitrix_id text NOT NULL,
  sent_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, kind, day, executor_bitrix_id)
);
CREATE INDEX IF NOT EXISTS tasker_executor_notices_day ON tasker_executor_notices (day);

INSERT INTO tasker_settings (key, value) VALUES ('done_note', '{"min_chars": 200}'::jsonb) ON CONFLICT (key) DO NOTHING;
INSERT INTO tasker_settings (key, value) VALUES ('calendar', '{"mode": "personal"}'::jsonb) ON CONFLICT (key) DO NOTHING;

INSERT INTO bot_channels (key, name, description, bot, enabled, sort, group_name, config) VALUES
  ('tasker_executor_notify', 'Задачник: напоминания исполнителю',
   'РОПу/тренеру по его задачам Задачника: на следующий день после постановки — «когда возьмёшь в работу?», если задача не запланирована; утром — список «сегодня с кем работа»; в день срока — если задача не закрыта. Пишет только исполнителю.',
   'Аналитик', true, 42, 'Задачник', '{}')
ON CONFLICT (key) DO NOTHING;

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
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON tasker_executor_notices TO %I', r.grantee);
    ELSE
      EXECUTE format('GRANT SELECT ON tasker_executor_notices TO %I', r.grantee);
    END IF;
    RAISE NOTICE 'grants → % (на repeat_kanban_events: %)', r.grantee, r.privs;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'JanCloude') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON tasker_executor_notices TO "JanCloude";
  END IF;
END $$;

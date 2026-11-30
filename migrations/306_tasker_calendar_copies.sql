-- 306: Задачник — событие в календарь каждого участника отдельно (ТЗ tz/2026-11-30_tasker.md п.5).
-- Приглашение-встреча Битрикса (is_meeting=Y) даёт участникам кнопки «Подтвердить / Отказаться»; убрать их нельзя.
-- Проверено 30.11 на портале: calendar.event.add без is_meeting/attendees → IS_MEETING=false, MEETING_STATUS='H',
-- в списке только владелец — кнопок нет. Поэтому в режиме tasker_settings.calendar.mode = 'personal' каждое
-- событие Задачника (сессия РОПа, задача со слотом, регулярное собрание, занятие тренера) ставится отдельным
-- простым событием в календарь организатора и каждого участника. Здесь — id этих копий, чтобы править/удалять.
-- host-копия (календарь организатора) тоже здесь; её id дублируется в calendar_event_id сущности.
-- БД: monolitika (systemDb). Накат — под monolitik. Идемпотентна.
-- Откат: DROP TABLE tasker_calendar_copies; (события в календарях останутся — удалить их можно сменой режима на
--        'meeting' до отката: синк сам снимет копии.)

CREATE TABLE IF NOT EXISTS tasker_calendar_copies (
  entity_type      text NOT NULL,              -- 'session' | 'task' | 'meeting' | 'training'
  entity_id        bigint NOT NULL,
  owner_bitrix_id  text NOT NULL,              -- в чьём календаре событие
  event_id         bigint NOT NULL,            -- id события Битрикса
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity_type, entity_id, owner_bitrix_id)
);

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
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON tasker_calendar_copies TO %I', r.grantee);
    ELSE
      EXECUTE format('GRANT SELECT ON tasker_calendar_copies TO %I', r.grantee);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'JanCloude') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON tasker_calendar_copies TO "JanCloude";
  END IF;
END $$;

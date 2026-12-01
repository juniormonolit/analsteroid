-- 310: «Висяки» канбана РОПа — отчёт директору по РОПам ботом «Аналитик» (ТЗ ai_docs/fresh_docs/tz/2026-12-01_rop-cycles-control.md).
-- БД: monolitika (systemDb), накатывать под владельцем схемы (monolitik). Идемпотентна.
--  1) функция бота rop_cycles в bot_channels: ВЫКЛЮЧЕНА, режим preview (dry-run) — отчёт уходит только previewTo (2098);
--     recipients (директор Осипов 1860 + владелец 2098) — правятся в «Настройки → Боты → Аналитик», режим — на вкладке «Висяки».
--  2) rop_cycle_checks — снимок каждой проверки (12:00 / 16:00 / 17:30): защита от повторной отправки (UNIQUE day+check)
--     и база «Δ к прошлому разу».
-- Движок: lib/jobs/ropCycles.ts, расписание — instrumentation.ts (ключ ropCycles в BACKGROUND_JOBS_ALLOW).
-- Откат: DELETE FROM bot_channels WHERE key = 'rop_cycles'; DROP TABLE rop_cycle_checks;

INSERT INTO bot_channels (key, name, description, bot, enabled, sort, group_name, config) VALUES
  ('rop_cycles', 'Висяки по РОПам (контроль циклов)',
   'Рабочие дни 12:15 / 16:15 / 17:45 — отчёт директору: у какого РОПа сколько сделок в колонках циклов без звонка, у каких менеджеров, что не раскидано. Режим «предпросмотр» — только владельцу; переключается на вкладке «Висяки» канбана РОПа.',
   'Аналитик', false, 17, 'Дайджесты', '{"recipients": ["1860", "2098"], "mode": "preview", "previewTo": "2098"}')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS rop_cycle_checks (
  id          bigserial PRIMARY KEY,
  day         date        NOT NULL,
  check_key   text        NOT NULL CHECK (check_key IN ('c12', 'c16', 'c1730')),
  mode        text        NOT NULL,
  eval_at     timestamptz NOT NULL,
  totals      jsonb       NOT NULL DEFAULT '{}',
  by_rop      jsonb       NOT NULL DEFAULT '{}',   -- { ropBitrixId | '-': висяков в группах этой проверки }
  recipients  text[]      NOT NULL DEFAULT '{}',
  sent        jsonb,                               -- { bitrixId: true|false }
  created_at  timestamptz NOT NULL DEFAULT now(),
  sent_at     timestamptz,
  UNIQUE (day, check_key)
);

-- Гранты роли приложения — как у repeat_kanban_events (тот же приём, что в 295).
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT grantee, string_agg(privilege_type, ',') AS privs FROM (
      SELECT grantee::text, privilege_type::text FROM information_schema.role_table_grants
       WHERE table_name = 'repeat_kanban_events' AND table_schema = current_schema()
      UNION ALL
      SELECT tableowner::text, 'OWNER' FROM pg_tables WHERE tablename = 'repeat_kanban_events' AND schemaname = current_schema()
    ) x
     WHERE grantee <> current_user AND grantee <> 'PUBLIC'
     GROUP BY grantee
  LOOP
    IF r.privs LIKE '%INSERT%' OR r.privs LIKE '%OWNER%' THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON rop_cycle_checks TO %I', r.grantee);
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE rop_cycle_checks_id_seq TO %I', r.grantee);
    ELSE
      EXECUTE format('GRANT SELECT ON rop_cycle_checks TO %I', r.grantee);
    END IF;
    RAISE NOTICE 'grants → % (на repeat_kanban_events: %)', r.grantee, r.privs;
  END LOOP;
END $$;

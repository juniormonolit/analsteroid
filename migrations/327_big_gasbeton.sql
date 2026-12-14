-- 327: «Большой чек по газобетону» (задача владельца 14.12, features/big-deals-kanban/gasbeton/).
--   Новая задача канбана БЧ (робот Битрикса) с суммой ≥ 250 000 ₽ и основной товарной группой сделки «Газобетон» →
--   задача Задачника по сделке на исполнителя (Лемантович, отдел «Газобетон») + сообщение бота «Аналитик» ей в личку.
--   big_gasbeton_marks       — отметка «по этой задаче БЧ уже поставили» (PK big_task_id): ровно одна задача Задачника
--                               на задачу БЧ; там же — дошло ли сообщение.
--   tasker_settings 'big_gasbeton' — порог, группа, люди, время срока, выключатель и отсечка since («только новые»,
--                               задним числом не создаём). Менять — UPDATE этого ключа, код не трогать:
--       UPDATE tasker_settings SET value = value || '{"min_amount": 300000}'::jsonb WHERE key = 'big_gasbeton';
--       UPDATE tasker_settings SET value = value || '{"executor_id": "<bitrix id>"}'::jsonb WHERE key = 'big_gasbeton';
--       UPDATE tasker_settings SET value = value || '{"enabled": false}'::jsonb WHERE key = 'big_gasbeton';   -- выключить
--     executor_id пустой — код ищет единственного сотрудника по executor_name в оргструктуре (sa.org_resolved_hierarchy,
--     затем public.employees); не нашёл или нашёл нескольких — ничего не создаёт и пишет в лог «задайте executor_id».
--   bot_channels 'big_gasbeton' — функция бота «Аналитик» (Настройки → Боты), включена: формат согласован владельцем.
-- Фоновая задача — bigGasbeton в BACKGROUND_JOBS_ALLOW (на проде DISABLE_BACKGROUND_JOBS=1).
-- БД: monolitika (systemDb), накат — под monolitik. Идемпотентна.
-- Откат: DROP TABLE big_gasbeton_marks; DELETE FROM tasker_settings WHERE key = 'big_gasbeton';
--        DELETE FROM bot_channels WHERE key = 'big_gasbeton';  (созданные задачи Задачника остаются — kind 'deal', marker 'TSK-bg<id БЧ>')

CREATE TABLE IF NOT EXISTS big_gasbeton_marks (
  big_task_id     bigint PRIMARY KEY,          -- id задачи БЧ в Битриксе
  deal_id         bigint,
  amount          numeric,
  product_group   text,
  tasker_task_id  bigint,                      -- tasker_tasks.id (NULL — задача ещё не создана, повторит следующий тик)
  notify_state    text CHECK (notify_state IN ('sent', 'disabled', 'failed')),
  notified_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- Настройки + отсечка «только новые» = момент наката. Исполнитель — если в public.employees ровно одна действующая
-- Лемантович (в sa.employees её нет); иначе пусто, код ищет сам по фамилии.
INSERT INTO tasker_settings (key, value)
SELECT 'big_gasbeton', jsonb_build_object(
  'enabled', true,
  'min_amount', 250000,
  'product_group', 'Газобетон',
  'executor_id', (SELECT CASE WHEN count(*) = 1 THEN min(bitrix_user_id::text) END
                    FROM public.employees WHERE is_active AND name ILIKE '%Лемантович%'),
  'executor_name', 'Лемантович',
  'creator_id', '1860',
  'auditor_ids', jsonb_build_array('1923'),
  'deadline_time', '17:50',
  'since', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
ON CONFLICT (key) DO NOTHING;

INSERT INTO bot_channels (key, name, description, bot, enabled, sort, group_name, config) VALUES
  ('big_gasbeton', 'Большой чек по газобетону',
   'Исполнителю (сейчас — Лемантович, отдел «Газобетон») — «Новый большой чек по газобетону»: клиент, сумма, менеджер и ссылка на задачу в Монолитике. Приходит, когда в канбане больших чеков появляется новая задача с суммой от 250 000 ₽ и основной товарной группой «Газобетон» (порог, группа и люди — tasker_settings big_gasbeton). Пишет только исполнителю.',
   'Аналитик', true, 45, 'Задачник', '{}')
ON CONFLICT (key) DO NOTHING;

-- ── Гранты роли приложения (как 323: копируем с repeat_kanban_events) ─────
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
    FOREACH t IN ARRAY ARRAY['big_gasbeton_marks'] LOOP
      IF r.privs LIKE '%INSERT%' OR r.privs LIKE '%OWNER%' THEN
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO %I', t, r.grantee);
      ELSE
        EXECUTE format('GRANT SELECT ON %I TO %I', t, r.grantee);
      END IF;
    END LOOP;
    RAISE NOTICE 'grants → % (на repeat_kanban_events: %)', r.grantee, r.privs;
  END LOOP;
END $$;

-- 315: шаблоны ответов РОПа в окне задачи канбана повторных (ТЗ ai_docs/fresh_docs/tz/2026-12-03_repeat-kanban-usability.md, п. 4).
-- Собрание 03.12: «каждый видит свои шаблоны, у каждого — галочка „публичный“; поверх — ответственный, который модерирует
-- публичные» (право action.repeat_kanban.templates_moderate, lib/auth/perms.ts). Подстановки {{…}} — те же, что у шаблонов
-- постановки (features/repeat-kanban/engine/templatePlaceholders.ts), плюс {{manager_first_name}}.
-- scope — где показывать: repeat / big (общий механизм с большими на будущее; сейчас канбан больших его не читает).
-- owner_user_id NULL — системный шаблон (стартовый набор ниже, тексты поправит Андрей Будковский).
-- БД: monolitika (systemDb), накатывать под владельцем схемы. Идемпотентна.
-- Откат: DROP TABLE kanban_reply_templates;

CREATE TABLE IF NOT EXISTS kanban_reply_templates (
  id             bigserial PRIMARY KEY,
  owner_user_id  uuid,                         -- users.id автора; NULL — системный
  owner_name     text,                         -- подпись «автор» в списке публичных
  name           text        NOT NULL,
  body           text        NOT NULL,
  is_public      boolean     NOT NULL DEFAULT false,
  scope          text[]      NOT NULL DEFAULT ARRAY['repeat'],
  sort           int         NOT NULL DEFAULT 0,
  seed_key       text UNIQUE,                  -- стартовый набор: повторный прогон не плодит копий
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     text
);
CREATE INDEX IF NOT EXISTS kanban_reply_templates_owner_idx ON kanban_reply_templates (owner_user_id);
CREATE INDEX IF NOT EXISTS kanban_reply_templates_public_idx ON kanban_reply_templates (is_public) WHERE is_public;

INSERT INTO kanban_reply_templates (owner_user_id, owner_name, name, body, is_public, sort, seed_key) VALUES
  (NULL, 'Монолитика', 'Дозванивайся',
   '{{manager_first_name}}, задача закрыта без ответа: дозванивайся. Сделай звонок, спроси, что строит и когда закупка, и напиши итог в чат задачи.',
   true, 10, 'repeat_redial'),
  (NULL, 'Монолитика', '3 стандартных вопроса + дело',
   E'{{manager_first_name}}, сделай звонок и спроси:\n1. Строитель или для себя?\n2. Что сейчас делает на объекте?\n3. Когда следующая закупка?\nПоставь себе дело на дату закупки и напиши итог в чат.',
   true, 20, 'repeat_3q'),
  (NULL, 'Монолитика', 'Что строит / работы на участке',
   E'{{manager_first_name}}, сделай звонок. Последняя покупка — {{last_purchase}}. Спроси, для чего покупал, что строит, какие работы сейчас ведутся на участке. Предложи {{recommended}}.',
   true, 30, 'repeat_works'),
  (NULL, 'Монолитика', 'Весна → сделай звонок',
   E'{{manager_first_name}}, сделай звонок: спроси, в каком месяце весной будет закупать. Скажи, что закрепил за ним скидку, и поставь дело на этот месяц.',
   true, 40, 'repeat_spring'),
  (NULL, 'Монолитика', '4 вопроса по дому',
   E'{{manager_first_name}}, сделай звонок и спроси:\n1. Дом готов внутри и снаружи (фасады)?\n2. Будете делать забор?\n3. Благоустройство — дорожки, парковка?\n4. Гараж или баня в следующем году?\nОтветы — в чат задачи.',
   true, 50, 'repeat_4q')
ON CONFLICT (seed_key) DO NOTHING;

-- Гранты роли приложения — как у repeat_kanban_events (тот же приём, что в 310).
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
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON kanban_reply_templates TO %I', r.grantee);
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE kanban_reply_templates_id_seq TO %I', r.grantee);
    ELSE
      EXECUTE format('GRANT SELECT ON kanban_reply_templates TO %I', r.grantee);
    END IF;
    RAISE NOTICE 'grants → % (на repeat_kanban_events: %)', r.grantee, r.privs;
  END LOOP;
END $$;

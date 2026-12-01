-- 307: Задачник — контроль планёрок через менеджеров (ТЗ tz/2026-11-30_tasker.md п.8, постановка владельца 01.12).
-- После вхождения регулярного собрания бот «Аналитик» выборочно спрашивает 2–3 участников-менеджеров кнопками, была ли
-- планёрка и как прошла; по ответам считается рейтинг вхождения (светофор). Код — features/tasker/meetings/polls/.
--
-- Шаблон опроса — ОДНА строка с вопросами в jsonb (tasker_poll_templates.questions), а не таблицы вопросов/вариантов:
--  - шаблон правится целиком одной формой («Задачник → Опросы собраний») и сохраняется целиком — нормализация дала бы
--    только diff-логику пересохранения трёх уровней без выигрыша;
--  - история от шаблона не зависит: опрос вхождения хранит снимок вопросов на момент старта (tasker_meeting_polls.questions),
--    ответ — снимок подписи, оценки и флагов (tasker_meeting_poll_answers), поэтому FK на вопрос/вариант не нужны;
--  - стабильность ссылок дают строковые id вопроса/варианта внутри jsonb (q1, o2…), сервер их проверяет и дописывает.
-- Формат questions: [{ id, text, type: 'buttons'|'text', weight: number,
--                      options: [{ id, label, score: 'positive'|'neutral'|'negative', stop: bool, redFlag: bool }] }]
-- Подстановки в тексте вопроса: {собрание}, {время}, {организатор}.
--
-- Таблицы:
--  tasker_poll_templates           — шаблоны (сид «Планёрка»), архив вместо удаления;
--  tasker_meetings.poll_template_id — шаблон у собрания (NULL = опроса нет), poll_enabled_at — с какого момента опрашиваем
--                                    (без опросов задним числом);
--  tasker_meeting_polls            — опрос одного вхождения (meeting_id + occ_date), снимок вопросов и названия;
--  tasker_meeting_poll_respondents — кого спросили: queued (ждёт — у человека другой активный опрос) → active → done /
--                                    stopped (стоп-ответ) / no_answer (к концу дня не ответил ни на что) / partial;
--  tasker_meeting_poll_answers     — ответы со снимком подписи, оценки, веса и флагов.
-- Функция бота tasker_meeting_polls — ВЫКЛЮЧЕНА (включает владелец после проверки). Фоновая задача — ключ meetingPolls
-- в BACKGROUND_JOBS_ALLOW.
-- БД: monolitika (systemDb). Накат — под monolitik; гранты — копией с repeat_kanban_events + явно JanCloude (как 305/306).
-- Идемпотентна.
-- Откат: ALTER TABLE tasker_meetings DROP COLUMN poll_template_id, DROP COLUMN poll_enabled_at;
--        DROP TABLE tasker_meeting_poll_answers, tasker_meeting_poll_respondents, tasker_meeting_polls, tasker_poll_templates;
--        DELETE FROM bot_channels WHERE key = 'tasker_meeting_polls';

CREATE TABLE IF NOT EXISTS tasker_poll_templates (
  id               bigserial PRIMARY KEY,
  title            text NOT NULL,
  -- сколько менеджеров опрашивать за вхождение
  respondents      int NOT NULL DEFAULT 3 CHECK (respondents BETWEEN 1 AND 10),
  -- через сколько минут после планового конца вхождения (начало + длительность) спрашивать
  delay_min        int NOT NULL DEFAULT 15 CHECK (delay_min BETWEEN 0 AND 240),
  questions        jsonb NOT NULL DEFAULT '[]'::jsonb,
  active           boolean NOT NULL DEFAULT true,
  -- системный ключ сида (для идемпотентности), у шаблонов из интерфейса — NULL
  seed_key         text UNIQUE,
  created_by_name  text,
  updated_by_name  text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE tasker_meetings ADD COLUMN IF NOT EXISTS poll_template_id bigint REFERENCES tasker_poll_templates(id) ON DELETE SET NULL;
ALTER TABLE tasker_meetings ADD COLUMN IF NOT EXISTS poll_enabled_at timestamptz;

CREATE TABLE IF NOT EXISTS tasker_meeting_polls (
  id                  bigserial PRIMARY KEY,
  meeting_id          bigint NOT NULL REFERENCES tasker_meetings(id) ON DELETE CASCADE,
  occ_date            date NOT NULL,
  template_id         bigint REFERENCES tasker_poll_templates(id) ON DELETE SET NULL,
  -- снимки на момент старта: правка шаблона/собрания не переписывает историю
  template_title      text NOT NULL,
  questions           jsonb NOT NULL,
  meeting_title       text NOT NULL,
  organizer_bitrix_id text NOT NULL,
  occ_start           timestamptz NOT NULL,
  duration_min        int NOT NULL,
  -- сколько участников-менеджеров было доступно для выбора (для пояснения «спросили 3 из 12»)
  candidates          int NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (meeting_id, occ_date)
);
CREATE INDEX IF NOT EXISTS tasker_meeting_polls_org_idx ON tasker_meeting_polls (organizer_bitrix_id, occ_date);
CREATE INDEX IF NOT EXISTS tasker_meeting_polls_date_idx ON tasker_meeting_polls (occ_date);

CREATE TABLE IF NOT EXISTS tasker_meeting_poll_respondents (
  id                  bigserial PRIMARY KEY,
  poll_id             bigint NOT NULL REFERENCES tasker_meeting_polls(id) ON DELETE CASCADE,
  bitrix_id           text NOT NULL,
  name                text,
  status              text NOT NULL DEFAULT 'queued'
                        CHECK (status IN ('queued', 'active', 'done', 'stopped', 'partial', 'no_answer')),
  -- индекс текущего вопроса в tasker_meeting_polls.questions
  q_index             int NOT NULL DEFAULT 0,
  -- id сообщения бота с текущим вопросом (снять кнопки после ответа)
  message_id          bigint,
  sent_at             timestamptz,
  reminded_at         timestamptz,
  finished_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (poll_id, bitrix_id)
);
-- «один человек — не больше одного активного опроса одновременно»
CREATE UNIQUE INDEX IF NOT EXISTS tasker_meeting_poll_resp_one_active ON tasker_meeting_poll_respondents (bitrix_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS tasker_meeting_poll_resp_open_idx ON tasker_meeting_poll_respondents (status) WHERE status IN ('queued', 'active');
CREATE INDEX IF NOT EXISTS tasker_meeting_poll_resp_person_idx ON tasker_meeting_poll_respondents (bitrix_id, created_at);

CREATE TABLE IF NOT EXISTS tasker_meeting_poll_answers (
  respondent_id   bigint NOT NULL REFERENCES tasker_meeting_poll_respondents(id) ON DELETE CASCADE,
  question_id     text NOT NULL,
  q_index         int NOT NULL,
  question_text   text NOT NULL,
  q_type          text NOT NULL CHECK (q_type IN ('buttons', 'text')),
  weight          numeric NOT NULL DEFAULT 1,
  -- кнопочный ответ: снимок варианта
  option_id       text,
  label           text,
  score           text CHECK (score IN ('positive', 'neutral', 'negative')),
  is_stop         boolean NOT NULL DEFAULT false,
  is_red_flag     boolean NOT NULL DEFAULT false,
  -- текстовый ответ / «Пропустить»
  text_answer     text,
  skipped         boolean NOT NULL DEFAULT false,
  answered_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (respondent_id, question_id)
);

-- Шаблон по умолчанию «Планёрка» (таблица ТЗ п.8).
INSERT INTO tasker_poll_templates (title, respondents, delay_min, seed_key, created_by_name, questions) VALUES
  ('Планёрка', 3, 15, 'planerka', 'миграция 307', $json$[
    {"id": "q1", "text": "Была ли сегодня {собрание} в {время}?", "type": "buttons", "weight": 1, "options": [
      {"id": "o1", "label": "Была", "score": "positive", "stop": false, "redFlag": false},
      {"id": "o2", "label": "Не было", "score": "negative", "stop": true, "redFlag": true},
      {"id": "o3", "label": "Меня не было", "score": "neutral", "stop": true, "redFlag": false}]},
    {"id": "q2", "text": "Сколько примерно шла?", "type": "buttons", "weight": 1, "options": [
      {"id": "o1", "label": "До 15 мин", "score": "positive", "stop": false, "redFlag": false},
      {"id": "o2", "label": "15–30 мин", "score": "neutral", "stop": false, "redFlag": false},
      {"id": "o3", "label": "Дольше 30", "score": "negative", "stop": false, "redFlag": false}]},
    {"id": "q3", "text": "Было полезно?", "type": "buttons", "weight": 1, "options": [
      {"id": "o1", "label": "Да", "score": "positive", "stop": false, "redFlag": false},
      {"id": "o2", "label": "Так себе", "score": "neutral", "stop": false, "redFlag": false},
      {"id": "o3", "label": "Нет", "score": "negative", "stop": false, "redFlag": false}]},
    {"id": "q4", "text": "Кратко — что обсуждали?", "type": "text", "weight": 1, "options": []}
  ]$json$::jsonb)
ON CONFLICT (seed_key) DO NOTHING;

INSERT INTO bot_channels (key, name, description, bot, enabled, sort, group_name, config) VALUES
  ('tasker_meeting_polls', 'Задачник: опрос после планёрки',
   'После вхождения регулярного собрания с выбранным шаблоном опроса спрашивает 2–3 случайных участников-менеджеров кнопками, была ли планёрка и как прошла (одно напоминание через 2 часа, потом не трогает). Организатору не пишет. Будни, рабочее время МСК.',
   'Аналитик', false, 43, 'Задачник', '{}')
ON CONFLICT (key) DO NOTHING;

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
    FOREACH t IN ARRAY ARRAY['tasker_poll_templates', 'tasker_meeting_polls', 'tasker_meeting_poll_respondents', 'tasker_meeting_poll_answers'] LOOP
      IF r.privs LIKE '%INSERT%' OR r.privs LIKE '%OWNER%' THEN
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO %I', t, r.grantee);
      ELSE
        EXECUTE format('GRANT SELECT ON %I TO %I', t, r.grantee);
      END IF;
    END LOOP;
    IF r.privs LIKE '%INSERT%' OR r.privs LIKE '%OWNER%' THEN
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE tasker_poll_templates_id_seq TO %I', r.grantee);
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE tasker_meeting_polls_id_seq TO %I', r.grantee);
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE tasker_meeting_poll_respondents_id_seq TO %I', r.grantee);
    END IF;
    RAISE NOTICE 'grants → % (на repeat_kanban_events: %)', r.grantee, r.privs;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'JanCloude') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON tasker_poll_templates, tasker_meeting_polls, tasker_meeting_poll_respondents,
      tasker_meeting_poll_answers TO "JanCloude";
    GRANT USAGE, SELECT ON SEQUENCE tasker_poll_templates_id_seq, tasker_meeting_polls_id_seq,
      tasker_meeting_poll_respondents_id_seq TO "JanCloude";
  END IF;
END $$;

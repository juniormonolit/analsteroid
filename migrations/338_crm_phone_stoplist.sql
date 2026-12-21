-- 338: стоп-лист номеров для карточек заказчиков (задача владельца 21.12: много дублей карточек по одному номеру,
--      «забанить, чтобы больше не создавались»). features/phone-stoplist.
--   Решение владельца: НИЧЕГО не удалять — при новой карточке (контакт/компания) с номером из списка или при вписывании
--   номера в другую карточку бот «Монолитика» пишет Осипову (1860) и Коваленко (1923): кто, ссылка на новую и на главную.
--   crm_phone_stoplist       — номера. Номер хранится ТОЛЬКО хэшем: sha256 от 10 цифр без кода страны (9XXXXXXXXX) + last4
--                              для маски «***1234» в тексте бота. main_* — главные карточки номера (они не нарушение).
--   crm_phone_stoplist_hits  — по какой карточке и номеру уже сообщили (PK: повторов нет). kind 'baseline' — карточки,
--                              существовавшие ДО включения номера: о них не сообщаем.
--   crm_phone_stoplist_state — отметка опроса-страховки (crm.contact/company.list по DATE_MODIFY раз в 15 минут).
--   bot_channels 'phone_stoplist' — функция бота, включена (решение владельца), получатели — config.recipients.
-- Добавить номер (номер в коммиты/WORKLOG не писать — только в psql):
--   INSERT INTO crm_phone_stoplist (phone_hash, last4, main_contact_id, main_company_id, note)
--   VALUES (encode(sha256(convert_to('9XXXXXXXXX', 'UTF8')), 'hex'), 'XXXX', <контакт>, <компания>, 'почему');
--   (+ при желании baseline: INSERT INTO crm_phone_stoplist_hits (entity_type, entity_id, phone_hash, kind, via) … 'baseline')
-- Выключить номер: UPDATE crm_phone_stoplist SET enabled = false WHERE last4 = 'XXXX';
-- Фоновая задача — phoneStoplist в BACKGROUND_JOBS_ALLOW (на проде DISABLE_BACKGROUND_JOBS=1). События — app/api/bitrix/crm-events,
-- токен BITRIX_CRM_EVENTS_APP_TOKEN.
-- БД: monolitika (systemDb), накат — под monolitik. Идемпотентна.
-- Откат: DROP TABLE crm_phone_stoplist_hits, crm_phone_stoplist_state, crm_phone_stoplist; DELETE FROM bot_channels WHERE key = 'phone_stoplist';

CREATE TABLE IF NOT EXISTS crm_phone_stoplist (
  phone_hash       text PRIMARY KEY CHECK (phone_hash ~ '^[0-9a-f]{64}$'),
  last4            text NOT NULL CHECK (last4 ~ '^[0-9]{4}$'),
  main_contact_id  bigint,
  main_company_id  bigint,
  note             text,
  enabled          boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS crm_phone_stoplist_hits (
  entity_type   text NOT NULL CHECK (entity_type IN ('contact', 'company')),
  entity_id     bigint NOT NULL,
  phone_hash    text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('created', 'updated', 'baseline')),
  actor_id      bigint,
  via           text NOT NULL CHECK (via IN ('event', 'poll', 'baseline')),
  notify_state  text CHECK (notify_state IN ('sent', 'failed')),
  notified_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity_type, entity_id, phone_hash)
);

CREATE TABLE IF NOT EXISTS crm_phone_stoplist_state (
  id            smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  polled_until  timestamptz
);

INSERT INTO bot_channels (key, name, description, bot, enabled, sort, group_name, config) VALUES
  ('phone_stoplist', 'Стоп-лист номеров',
   'Когда в Битриксе заводят карточку контакта или компании с номером из стоп-листа (или вписывают такой номер в другую карточку) — сообщение: кто, ссылка на новую карточку и на главную. Номер в тексте — маской. Ничего не удаляет. Получатели — config.recipients (по умолчанию Осипов и Коваленко).',
   'Аналитик', true, 46, 'CRM', '{"recipients": ["1860", "1923"]}')
ON CONFLICT (key) DO NOTHING;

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
    FOREACH t IN ARRAY ARRAY['crm_phone_stoplist', 'crm_phone_stoplist_hits', 'crm_phone_stoplist_state'] LOOP
      IF r.privs LIKE '%INSERT%' OR r.privs LIKE '%OWNER%' THEN
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO %I', t, r.grantee);
      ELSE
        EXECUTE format('GRANT SELECT ON %I TO %I', t, r.grantee);
      END IF;
    END LOOP;
    RAISE NOTICE 'grants → % (на repeat_kanban_events: %)', r.grantee, r.privs;
  END LOOP;
END $$;

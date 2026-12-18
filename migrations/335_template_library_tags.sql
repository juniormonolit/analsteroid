-- 335: общая библиотека шаблонов «Мои шаблоны» с тегами (встреча владельца 17.12, план утверждён 18.12:
-- «везде, где можно писать комментарии при постановке задач, нужны шаблоны; разделить на группы под тегами —
-- два базовых ЮЛ и ЧЛ, плюс свои группы»). Основа — kanban_reply_templates (315, шаблоны ответов повторки): свои,
-- публичные (галочка), системные (owner NULL). Сюда же переезжают «Мои шаблоны вопросов» канбана больших
-- (users.ui_prefs.bigDealsTemplates) — лениво, при первом открытии библиотеки человеком (features/templates/engine);
-- JSON в ui_prefs остаётся резервом. Стартовый набор РОПа Осипова — системными публичными шаблонами ниже.
--   • kanban_reply_templates.kind: 'text' — вставляется как есть; 'questions' — строки, вставка нумерованным списком.
--   • kanban_reply_templates.legacy_key: id шаблона из ui_prefs (перенос не плодит копий).
--   • scope больше не фильтрует: шаблон работает во всех разделах (колонка остаётся для истории).
--   • template_tags: базовые ЧЛ/ЮЛ (system_key, не удаляются и не переименовываются), общие (owner NULL, заводят
--     админ и модератор шаблонов), личные (owner = автор, видит только он).
--   • template_tag_links: user_id NULL — тег шаблона от автора (у публичных/системных — автор или модератор);
--     user_id = человек — он сам разложил чужой публичный шаблон по своим тегам.
--   • Право action.templates.moderate (lib/auth/perms.ts) — тем же людям, у кого есть action.repeat_kanban.templates_moderate
--     (в ролях и персонально); новых людей не добавляем.
-- БД: monolitika (systemDb). Накат — под владельцем схемы. Идемпотентна.
-- Откат: DROP TABLE template_tag_links, template_tags; ALTER TABLE kanban_reply_templates DROP COLUMN kind, DROP COLUMN legacy_key;
--        DELETE FROM kanban_reply_templates WHERE seed_key LIKE 'big\_%';
--        UPDATE roles SET permissions = array_remove(permissions, 'action.templates.moderate');
--        UPDATE users SET section_overrides = array_remove(section_overrides, 'action.templates.moderate');

ALTER TABLE kanban_reply_templates ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'text';
ALTER TABLE kanban_reply_templates ADD COLUMN IF NOT EXISTS legacy_key text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'kanban_reply_templates_kind_chk') THEN
    ALTER TABLE kanban_reply_templates ADD CONSTRAINT kanban_reply_templates_kind_chk CHECK (kind IN ('text', 'questions'));
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS kanban_reply_templates_legacy_idx ON kanban_reply_templates (owner_user_id, legacy_key) WHERE legacy_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS template_tags (
  id             bigserial PRIMARY KEY,
  owner_user_id  uuid,                    -- NULL — общий (или базовый, если system_key)
  name           text        NOT NULL,
  system_key     text UNIQUE,             -- 'chl' / 'ul' — базовые
  sort           int         NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     text
);
CREATE UNIQUE INDEX IF NOT EXISTS template_tags_name_idx
  ON template_tags (COALESCE(owner_user_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));

CREATE TABLE IF NOT EXISTS template_tag_links (
  template_id  bigint NOT NULL REFERENCES kanban_reply_templates (id) ON DELETE CASCADE,
  tag_id       bigint NOT NULL REFERENCES template_tags (id) ON DELETE CASCADE,
  user_id      uuid                       -- NULL — тег от автора шаблона; иначе — личная раскладка этого человека
);
CREATE UNIQUE INDEX IF NOT EXISTS template_tag_links_uq
  ON template_tag_links (template_id, tag_id, COALESCE(user_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX IF NOT EXISTS template_tag_links_tag_idx ON template_tag_links (tag_id);

INSERT INTO template_tags (owner_user_id, name, system_key, sort) VALUES
  (NULL, 'ЧЛ', 'chl', 1),
  (NULL, 'ЮЛ', 'ul', 2)
ON CONFLICT (system_key) DO NOTHING;

-- Стартовый набор «Мои шаблоны вопросов» РОПа Осипова (features/big-deals-kanban/engine/templateDefaults.ts) — общими.
INSERT INTO kanban_reply_templates (owner_user_id, owner_name, name, body, kind, is_public, sort, seed_key) VALUES
  (NULL, 'РОП Осипов', 'Частные · Созвонился и озвучил', E'Сделана бронь? Если нет — причина?\nЕсть ли цена дешевле / наша цена лучшая?\nЗапросил коммерческое с более дешёвой ценой? Какая цена у заказчика (товар и доставка)?\nСкинул аналог?\nКакая чёткая договорённость о следующем шаге?', 'questions', true, 100, 'big_pcalled'),
  (NULL, 'РОП Осипов', 'Частные · Надо подтвердить', E'Подтвердил бронь? Если нет — причина?\nЕсть ли цена дешевле / наша цена лучшая?\nЗапросил коммерческое с более дешёвой ценой? Какая цена у заказчика (товар и доставка)?\nКакая чёткая договорённость о следующем шаге?', 'questions', true, 110, 'big_pconfirm'),
  (NULL, 'РОП Осипов', 'Из подтверждённой брони в продажу', E'Поставил в продажу?\nЕсли нет — причина?\nЕсли нет — спросил, есть ли цена дешевле?', 'questions', true, 120, 'big_pbooked'),
  (NULL, 'РОП Осипов', 'Частные · Есть дешевле', E'Предлагал аналог?\nПроговорил общую выгоду аналога (сумму)?\nЕсли сделаем дешевле — возьмёт у нас?\nКогда собирается закупать материал?\nСкинь КП/счёт сюда.', 'questions', true, 130, 'big_pcheaper'),
  (NULL, 'РОП Осипов', 'Пора звонить', E'Пора позвонить, узнать по закупке.\nЗабронировать.\nУзнать, есть ли дешевле!', 'questions', true, 140, 'big_pcall'),
  (NULL, 'РОП Осипов', 'Юрлица · Отправлено КП', E'Когда закупка?\nОтправлен счёт? Если нет — почему?\nКогда оплата?\nЕсть ли цена дешевле?\nЕсть встречное предложение?', 'questions', true, 150, 'big_ckp'),
  (NULL, 'РОП Осипов', 'Юрлица · Счёт отправлен', E'Созвонился после выставления счёта?\nКогда собирается закупать материал?\nБудет покупать у нас?\nЕсть цена дешевле?\nЗапросил коммерческое с более дешёвой ценой?', 'questions', true, 160, 'big_cinvoice'),
  (NULL, 'РОП Осипов', 'Юрлица · Ждёт оплату', E'Когда оплата?\nНаша цена лучшая, ждём оплату счёта?\nКогда собирается закупать материал?', 'questions', true, 170, 'big_cpay'),
  (NULL, 'РОП Осипов', 'Юрлица · Есть дешевле', E'Звонок по скрипту «Юрлица»: отработка цены дешевле и встречного предложения. О результате отпиши!\nПредлагал аналог?\nПроговорил общую выгоду аналога (сумму)?\nЕсли сделаем дешевле — возьмёт у нас?\nСкинь КП/счёт сюда.', 'questions', true, 180, 'big_ccheaper')
ON CONFLICT (seed_key) DO NOTHING;

-- Теги стартового набора — по названию: «Частные…» → ЧЛ, «Юрлица…» → ЮЛ.
INSERT INTO template_tag_links (template_id, tag_id, user_id)
SELECT t.id, g.id, NULL FROM kanban_reply_templates t
  JOIN template_tags g ON g.system_key = CASE WHEN t.name ~* '^(частн|физ)' THEN 'chl' WHEN t.name ~* '^(юр|стройкомп|компан)' THEN 'ul' END
 WHERE t.seed_key LIKE 'big\_%'
ON CONFLICT DO NOTHING;

-- Право модерации общей библиотеки — тем же, у кого модерация шаблонов повторки.
UPDATE roles SET permissions = array_append(permissions, 'action.templates.moderate')
 WHERE 'action.repeat_kanban.templates_moderate' = ANY(permissions) AND NOT 'action.templates.moderate' = ANY(permissions);
UPDATE users SET section_overrides = array_append(section_overrides, 'action.templates.moderate')
 WHERE 'action.repeat_kanban.templates_moderate' = ANY(section_overrides) AND NOT 'action.templates.moderate' = ANY(section_overrides);

-- Права роли приложения — как у kanban_reply_templates.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT grantee, string_agg(privilege_type, ', ') AS privs FROM (
      SELECT grantee::text, privilege_type::text FROM information_schema.role_table_grants
       WHERE table_name = 'kanban_reply_templates' AND table_schema = current_schema()
      UNION ALL
      SELECT tableowner::text, 'OWNER' FROM pg_tables WHERE tablename = 'kanban_reply_templates' AND schemaname = current_schema()
    ) x
     WHERE grantee <> current_user AND grantee <> 'PUBLIC'
     GROUP BY grantee
  LOOP
    IF r.privs LIKE '%INSERT%' OR r.privs LIKE '%OWNER%' THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON template_tags, template_tag_links TO %I', r.grantee);
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE template_tags_id_seq TO %I', r.grantee);
    ELSE
      EXECUTE format('GRANT SELECT ON template_tags, template_tag_links TO %I', r.grantee);
    END IF;
    RAISE NOTICE 'grants → % (на kanban_reply_templates: %)', r.grantee, r.privs;
  END LOOP;
END $$;

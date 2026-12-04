-- 314: Шаблоны ответов логистов (канбан запросов логистам v2, спека LOGIST_REQUESTS_SPEC.md «v2 (04.12)», п.4).
-- Код — features/logist-kanban/engine/templates/, API — app/api/logist-kanban/templates/, UI — features/logist-kanban/ui/templates/.
--
-- Одна таблица на общие и личные шаблоны:
--  scope = 'shared'   — общие, ведёт руководитель логистов / админ; group_ids — проекты Битрикса (пусто = все проекты снабжения);
--  scope = 'personal' — личные, owner_bitrix_id = bitrix id логиста; group_ids всегда пусто.
--  kind  = 'question' — «вопрос менеджеру» (задача не закрывается, статус/SLA не трогаем);
--          'result'   — «результат» (закрывает задачу).
--  body — текст с плейсхолдерами {manager_name} {deal_id} {deal_url} {product_group} {volume} {address} {logist_name};
--         подстановка — engine/templates/render.ts (неизвестный плейсхолдер остаётся как есть).
--  seed_key — ключ стартового шаблона (сид ниже = engine/templates/defaults.ts); у созданных руками NULL.
-- Удаление — настоящее: на шаблон ничто не ссылается (отправленный текст уже лежит в чате задачи Битрикса).
--
-- БД: system (monolitika), накатывать под monolitik. Идемпотентна (IF NOT EXISTS, ON CONFLICT DO NOTHING).
-- ПОРЯДОК ВЫКАТКИ: миграция, потом код (без таблицы API шаблонов отдаёт 500, остальной канбан не задет).
-- Откат: DROP TABLE logist_reply_templates;

BEGIN;

CREATE TABLE IF NOT EXISTS logist_reply_templates (
  id               serial PRIMARY KEY,
  scope            text NOT NULL CHECK (scope IN ('shared', 'personal')),
  kind             text NOT NULL CHECK (kind IN ('question', 'result')),
  name             text NOT NULL CHECK (length(name) BETWEEN 2 AND 60),
  body             text NOT NULL CHECK (length(body) BETWEEN 2 AND 4000),
  group_ids        int[] NOT NULL DEFAULT '{}',
  owner_bitrix_id  text,
  sort_order       int NOT NULL DEFAULT 0,
  active           boolean NOT NULL DEFAULT true,
  seed_key         text UNIQUE,
  created_by       text,
  updated_by       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT logist_reply_templates_owner_chk CHECK (
    (scope = 'personal' AND owner_bitrix_id IS NOT NULL AND group_ids = '{}')
    OR (scope = 'shared' AND owner_bitrix_id IS NULL))
);

CREATE INDEX IF NOT EXISTS logist_reply_templates_personal_idx
  ON logist_reply_templates (owner_bitrix_id, sort_order) WHERE scope = 'personal';
CREATE INDEX IF NOT EXISTS logist_reply_templates_shared_idx
  ON logist_reply_templates (sort_order) WHERE scope = 'shared';

COMMENT ON TABLE logist_reply_templates IS
  'Шаблоны ответов логистов (миграция 314): общие (scope=shared, ведёт руководитель логистов) и личные (personal). kind: question — вопрос менеджеру, result — закрывает задачу. Код: features/logist-kanban/engine/templates/.';
COMMENT ON COLUMN logist_reply_templates.group_ids IS
  'Только shared: проекты Битрикса (group_id), где шаблон предлагается; пусто = все проекты снабжения.';

-- Права роли приложения: как у repeat_kanban_events (тот же способ, что в 307/311).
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
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON logist_reply_templates TO %I', r.grantee);
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE logist_reply_templates_id_seq TO %I', r.grantee);
    ELSE
      EXECUTE format('GRANT SELECT ON logist_reply_templates TO %I', r.grantee);
    END IF;
    RAISE NOTICE 'grants → % (на repeat_kanban_events: %)', r.grantee, r.privs;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'JanCloude') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON logist_reply_templates TO "JanCloude";
    GRANT USAGE, SELECT ON SEQUENCE logist_reply_templates_id_seq TO "JanCloude";
  END IF;
END $$;

-- Стартовый набор общих шаблонов (= engine/templates/defaults.ts; сверяет assert-templates.ts).
-- ON CONFLICT DO NOTHING: повторный прогон не затирает правки руководителя.
INSERT INTO logist_reply_templates (scope, kind, name, body, sort_order, seed_key) VALUES
  ('shared', 'question', $tpl$Запрос большой — нужны данные по объекту$tpl$,
   $tpl${manager_name}, по сделке {deal_id} большой объём / объектный материал — чтобы закрепить карточку объекта, пришлите, пожалуйста:
1. Наименование объекта.
2. Адрес объекта (вплоть до дома или координаты).
3. Заказчик — кто он и какая у него роль на объекте.
4. Подрядчик.
5. Общий объём по объекту и сроки поставок.
Как закрепим объект — пришлю расчёт.$tpl$,
   10, 'big_object'),
  ('shared', 'question', $tpl$Нужен точный адрес доставки$tpl$,
   $tpl${manager_name}, по сделке {deal_id} нужен точный адрес доставки — вплоть до дома или координаты. Без него не посчитать доставку.
Если есть ограничения на въезд (пропуск, тоннаж, длинномер) или нужна разгрузка манипулятором — напишите.$tpl$,
   20, 'clarify_address'),
  ('shared', 'question', $tpl$Уточнить номенклатуру, объём и оплату$tpl$,
   $tpl${manager_name}, по запросу «{product_group}» уточните, пожалуйста:
— точную номенклатуру: марка, размер, толщина, цвет (или пришлите спецификацию / чертежи);
— корректный объём и единицы (м³, т, шт, упаковки, поддоны);
— форму оплаты: наличные или безнал — цены разные.$tpl$,
   30, 'clarify_product'),
  ('shared', 'question', $tpl$Запросил у поставщика — жду ответ$tpl$,
   $tpl${manager_name}, по сделке {deal_id} запрос отправлен поставщику, ответ ожидаю …
Как придёт — сразу напишу здесь.$tpl$,
   40, 'waiting_supplier'),
  ('shared', 'result', $tpl$Расчёт: материал + доставка$tpl$,
   $tpl${manager_name}, расчёт по сделке {deal_id} ({product_group}, {volume}):
Материал: … — … ₽ за ед., наш минимум за наличку / в безнале.
Наличие: в наличии / под заказ, срок …
Доставка: … рейсов по … ₽ (с НДС), машина: …
Итого: … ₽$tpl$,
   50, 'calc_ready'),
  ('shared', 'result', $tpl$Стоимость доставки$tpl$,
   $tpl${manager_name}, доставка по сделке {deal_id}: … рейсов по … ₽ (с НДС), итого … ₽.
Машина: шаланда / тонар / самосвал / манипулятор …
Разгрузка: …$tpl$,
   60, 'delivery_only'),
  ('shared', 'result', $tpl$Ниже не сможем — наш минимум$tpl$,
   $tpl${manager_name}, по сделке {deal_id} ниже не сможем: наш минимум — … ₽ за ед. (наличные / безнал).
Можем предложить вместо: …$tpl$,
   70, 'below_min'),
  ('shared', 'result', $tpl$Нет в наличии — предлагаю аналог$tpl$,
   $tpl${manager_name}, «{product_group}» в нужном объёме нет в наличии.
Можем предложить: … — … ₽ за ед., в наличии / срок …
Если аналог не подходит — верните задачу, поищу дальше.$tpl$,
   80, 'analog'),
  ('shared', 'result', $tpl$Под заказ: мин. партия и срок$tpl$,
   $tpl${manager_name}, позиция по сделке {deal_id} — под заказ.
Минимальная партия: …
Цена: … ₽ за ед.
Срок поставки: … рабочих дней.$tpl$,
   90, 'under_order'),
  ('shared', 'result', $tpl$Не поставляем / привезти не можем$tpl$,
   $tpl${manager_name}, по сделке {deal_id} привезти не сможем: …
Аналогов у наших поставщиков нет.$tpl$,
   100, 'cannot_deliver')
ON CONFLICT (seed_key) DO NOTHING;

COMMIT;

SELECT scope, kind, count(*) FROM logist_reply_templates GROUP BY 1, 2 ORDER BY 1, 2;

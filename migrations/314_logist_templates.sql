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
   $tpl${manager_name}, запрос по сделке {deal_id} большой — чтобы закрепить карточку объекта, пришлите, пожалуйста, данные по объекту:
— название объекта и заказчик (компания);
— точный адрес объекта / координаты точки выгрузки;
— общий объём по объекту и график поставок по месяцам;
— кто принимает на объекте (должность, контакт — в карточку сделки).
Как закрепим объект — пришлю расчёт.$tpl$,
   10, 'big_object'),
  ('shared', 'question', $tpl$Уточнить адрес и условия выгрузки$tpl$,
   $tpl${manager_name}, по сделке {deal_id} уточните, пожалуйста, условия выгрузки по адресу {address}:
— точка выгрузки (координаты или ориентир);
— пройдёт ли длинномер / нужен манипулятор;
— ограничения по тоннажу, пропуска, время приёмки.$tpl$,
   20, 'clarify_unloading'),
  ('shared', 'question', $tpl$Уточнить товар и объём$tpl$,
   $tpl${manager_name}, по запросу «{product_group}», {volume} уточните, пожалуйста:
— марка / класс / характеристики (или пришлите спецификацию);
— точный объём и единицы (м³, т, шт, поддоны);
— можно ли аналог, если нужной позиции нет.$tpl$,
   30, 'clarify_product'),
  ('shared', 'question', $tpl$Уточнить дату поставки и оплату$tpl$,
   $tpl${manager_name}, по сделке {deal_id} уточните, пожалуйста:
— на какую дату и время нужна поставка (одной машиной или частями);
— форма оплаты: с НДС / без НДС, предоплата или по факту.
От этого зависит выбор базы и цена доставки.$tpl$,
   40, 'clarify_date'),
  ('shared', 'result', $tpl$Расчёт готов (материал + доставка)$tpl$,
   $tpl${manager_name}, расчёт по сделке {deal_id}: {product_group}, {volume}, адрес: {address}.
Материал: … ₽ за ед.
Доставка: … машин × … ₽
Итого: … ₽
Срок поставки: …
Цена действует до: …
{logist_name}$tpl$,
   50, 'calc_ready'),
  ('shared', 'result', $tpl$Стоимость доставки$tpl$,
   $tpl${manager_name}, доставка по сделке {deal_id} на адрес {address}: … машин × … ₽, итого … ₽.
Тип машины: …
Ближайшая дата: …$tpl$,
   60, 'delivery_only'),
  ('shared', 'result', $tpl$Нет в наличии — предлагаю аналог$tpl$,
   $tpl${manager_name}, «{product_group}» в нужном объёме сейчас нет.
Аналог: … — цена … ₽ за ед., срок …
Ближайшее поступление оригинала: …
Если аналог не подходит — верните задачу, буду искать дальше.$tpl$,
   70, 'analog'),
  ('shared', 'result', $tpl$Самовывоз$tpl$,
   $tpl${manager_name}, по сделке {deal_id} — самовывоз.
База: …
Цена: … ₽ за ед., отгрузка с … по …
Погрузка: …$tpl$,
   80, 'pickup'),
  ('shared', 'result', $tpl$Не можем привезти$tpl$,
   $tpl${manager_name}, по сделке {deal_id} привезти не сможем: …
Что можем предложить вместо: …$tpl$,
   90, 'cannot_deliver')
ON CONFLICT (seed_key) DO NOTHING;

COMMIT;

SELECT scope, kind, count(*) FROM logist_reply_templates GROUP BY 1, 2 ORDER BY 1, 2;

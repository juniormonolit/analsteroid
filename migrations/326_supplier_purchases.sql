-- 326: «Поставщики и закупки» в окне запроса логисту — копия Базы поставщиков (ТСК Монолит) в system.
-- Владелец 10.12: логисту (не менеджеру) по товарам запроса видеть, у кого и почём мы их покупали.
--
-- Источник — ночной архив Базы поставщиков (только чтение, ssh-архив): data3.json (закупки 1С + котировки снабжения)
-- и suppliers.db (карточки, контакты). Таблицы целиком перезаливает импортёр одной транзакцией
-- (features/logist-kanban/engine/suppliers/importer.ts; вручную — scripts/import-supplier-db.ts, ночью — фоновая задача
-- supplierDb в instrumentation.ts). Руками в эти таблицы не писать: следующий импорт всё затрёт.
--
--   supdb_products   — номенклатура (data3.prod: имя1 + ' ' + имя2 = имя 1С/каталога Битрикса), id = индекс в архиве;
--   supdb_suppliers  — поставщики (data3.sup) + основной контакт из suppliers.db (sup_contacts по ИНН);
--   supdb_purchases  — агрегаты закупок 1С товар × поставщик × регион (data3.pp): документы, объём, сумма,
--                      средняя и последняя цена, первая и последняя дата;
--   supdb_quotes     — котировки снабжения (data3.quotes): цена поставщика по задаче Битрикса (task_id);
--   supdb_meta       — когда и из какой сборки залито (key/value).
-- Сырые строки закупок (data3.lines, 120 тыс.) не берём — окну хватает агрегатов.
--
-- ВНУТРИ ПДн (контакты поставщиков, ФИО сотрудников снабжения в котировках). Отдаёт только
-- GET /api/logist-kanban/v2/task/{id}/suppliers — логистам и руководителям снабжения (проверка на сервере).
--
-- БД: system (monolitika), накатывать под monolitik. Идемпотентна (IF NOT EXISTS).
-- ПОРЯДОК ВЫКАТКИ: миграция, потом код (без таблиц блок пишет «база поставщиков не загружена», окно не падает).
-- Откат: DROP TABLE supdb_quotes, supdb_purchases, supdb_suppliers, supdb_products, supdb_meta;

BEGIN;

CREATE TABLE IF NOT EXISTS supdb_products (
  id         int PRIMARY KEY,
  name       text NOT NULL,
  /** нормализованное имя (match.ts normName) — точное сопоставление позиций запроса */
  name_norm  text NOT NULL,
  category   text,
  unit       text
);
CREATE INDEX IF NOT EXISTS supdb_products_norm_idx ON supdb_products (name_norm);

CREATE TABLE IF NOT EXISTS supdb_suppliers (
  id             int PRIMARY KEY,
  name           text NOT NULL,
  inn            text,
  kind           text,
  profile        text,
  contact_name   text,
  contact_phone  text,
  contact_email  text
);
CREATE INDEX IF NOT EXISTS supdb_suppliers_inn_idx ON supdb_suppliers (inn);

CREATE TABLE IF NOT EXISTS supdb_purchases (
  product_id   int NOT NULL,
  supplier_id  int NOT NULL,
  /** СПб / МСК / КРД / ЕКБ (data3.regions) */
  region       text NOT NULL,
  docs         int NOT NULL,
  qty          numeric NOT NULL,
  sum          numeric NOT NULL,
  avg_price    numeric,
  last_price   numeric,
  first_date   date,
  last_date    date,
  PRIMARY KEY (product_id, supplier_id, region)
);

CREATE TABLE IF NOT EXISTS supdb_quotes (
  id             int PRIMARY KEY,
  product_id     int NOT NULL,
  supplier_id    int,
  /** поставщик текстом, как его записал логист (если отличался от сопоставленного) */
  supplier_text  text,
  region         text,
  quote_date     date NOT NULL,
  price          numeric NOT NULL,
  /** оплата наличными (oi = управленческая организация) */
  cash           boolean NOT NULL DEFAULT false,
  task_id        bigint,
  employee       text
);
CREATE INDEX IF NOT EXISTS supdb_quotes_product_idx ON supdb_quotes (product_id, quote_date DESC);

CREATE TABLE IF NOT EXISTS supdb_meta (
  key    text PRIMARY KEY,
  value  text NOT NULL
);

COMMENT ON TABLE supdb_products IS 'База поставщиков (миграция 326): номенклатура закупок 1С, id = индекс data3.prod. Перезаливает импортёр engine/suppliers/importer.ts.';
COMMENT ON TABLE supdb_suppliers IS 'База поставщиков (326): поставщики data3.sup + основной контакт (ПДн). Только логистам.';
COMMENT ON TABLE supdb_purchases IS 'База поставщиков (326): агрегаты закупок 1С товар × поставщик × регион (data3.pp).';
COMMENT ON TABLE supdb_quotes IS 'База поставщиков (326): котировки снабжения по задачам Битрикса (data3.quotes).';
COMMENT ON TABLE supdb_meta IS 'База поставщиков (326): метаданные последнего импорта.';

-- Права роли приложения: как у repeat_kanban_events (тот же способ, что в 316/325) + JanCloude.
-- Импортёр работает ролью приложения: нужны INSERT/DELETE.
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
    FOREACH t IN ARRAY ARRAY['supdb_products', 'supdb_suppliers', 'supdb_purchases', 'supdb_quotes', 'supdb_meta'] LOOP
      IF r.privs LIKE '%INSERT%' OR r.privs LIKE '%OWNER%' THEN
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO %I', t, r.grantee);
      ELSE
        EXECUTE format('GRANT SELECT ON %I TO %I', t, r.grantee);
      END IF;
    END LOOP;
    RAISE NOTICE 'grants → % (на repeat_kanban_events: %)', r.grantee, r.privs;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'JanCloude') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON supdb_products, supdb_suppliers, supdb_purchases, supdb_quotes, supdb_meta TO "JanCloude";
  END IF;
END $$;

COMMIT;

-- 333: Поиск на доске повторки (владелец 17.12: «по имени, по товару, по менеджеру, по РОПу, что угодно») — телефоны и ИНН
-- заказчиков, которых нет в базах аналитики. Заполняет фоновый прогрев features/repeat-kanban/engine/searchIndex.ts
-- (warmSearchKeys: crm.contact.list / crm.company.list PHONE, crm.requisite.list RQ_INN — только чтение Битрикса).
-- ПДн: телефоны — ТОЛЬКО нормализованные цифры (phoneKey, последние 10 у российских), для сравнения с запросом; нигде не
-- выводятся и не логируются. Пустые массивы — «в Битриксе нет», штамп, чтобы не спрашивать снова 30 дней.
-- БД: monolitika (systemDb), накат — под monolitik. Идемпотентна. Откат: DROP TABLE client_search_keys.

CREATE TABLE IF NOT EXISTS client_search_keys (
  client_ref  text PRIMARY KEY,                -- 'c<contact_id>' | 'k<company_id>'
  phones      text[] NOT NULL DEFAULT '{}',    -- только цифры
  inn         text[] NOT NULL DEFAULT '{}',
  synced_at   timestamptz NOT NULL DEFAULT now()
);

-- ── Гранты роли приложения (как 287/291: копируем с repeat_kanban_events) ─────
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
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON client_search_keys TO %I', r.grantee);
    ELSE
      EXECUTE format('GRANT SELECT ON client_search_keys TO %I', r.grantee);
    END IF;
    RAISE NOTICE 'grants → % (на repeat_kanban_events: %)', r.grantee, r.privs;
  END LOOP;
END $$;

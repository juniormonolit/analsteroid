-- 325: «Товары КЦ в сделке» — соответствие «категория КЦ → товарные группы позиций» + метрики.
--
-- Задача владельца 09.12: в отчётах «По категории КЦ» видеть, есть ли в сделке ФАКТИЧЕСКИ товары её
-- КЦ-категории, а на уровне менеджера/отдела — «в скольких сделках из скольких».
--
-- Почему нужна таблица: категория КЦ сделки (sa.deals.product_group_id → sa.product_groups, 96 активных)
-- и группа позиции (sa.deals.products[].head_group_id → sa.head_groups, 57) — РАЗНЫЕ справочники.
-- Совпадают по названию лишь 18 категорий, точное совпадение покрывает 29 % сделок с товарами (проверка
-- на проде 09.12). Поэтому — явная таблица «многие ко многим», правится на странице /kc-goods-map.
--
-- kc_goods_map
--   product_group_id  — категория КЦ (sa.product_groups.id);
--   head_group_id     — группа позиции (products[].head_group_id), считается «товаром этой категории»;
--   name_pattern      — необязательное уточнение по названию позиции: части названия через «|»,
--                       без учёта регистра, ПОДСТРОКОЙ (не регэксп — одинаково в SQL и в коде,
--                       ошибиться синтаксисом нельзя). Пусто — подходит любая позиция группы.
--                       Нужно, когда одна группа покрывает несколько категорий: «Теплоизоляция и
--                       утеплитель» — и минвата, и ЭППС.
--   source            — 'auto' (сид этой миграции) | 'manual' (правка на странице).
-- Совпадение сделки (lib/reports/kcGoods.ts — чистая функция, sqlGen.ts — то же в SQL):
--   есть хотя бы одна позиция, у которой (category, head_group_id) есть в таблице и (если задан
--   name_pattern) название содержит одну из частей.
--
-- Сид — по данным, на момент наката: для каждой категории КЦ берутся группы позиций её сделок за
-- последние 12 месяцев по ЧИСЛУ СДЕЛОК (доля = сделок категории, где есть позиция группы / сделок категории
-- с товарами). Не по сумме: на проде мусорные позиции на миллиарды («Грунт и навоз» → «Теплоизоляция» 99 % по
-- сумме при 15 сделках из 907) переворачивали выбор. Первая по числу сделок — всегда + до двух с долей ≥ 30 %,
-- если группа не главная у другой категории,
-- плюс группа, с названия которой начинается название категории («Щебень, ЩПС…» → «Щебень»).
-- Сопутствующие услуги (Перевозка, Аренда спецтехники, Служебная, Ошибка, Разное, Для логистов)
-- товаром категории не считаются — кроме категорий-услуг (название начинается с «Вывоз», «Услуг»,
-- «Аренд», «Доставк», «Перевоз»). Утеплители: группа «Теплоизоляция…» у категорий минваты/ЭППС/ППС
-- получает name_pattern (ключевые слова ниже). Просмотр сида до наката —
-- side-session-notes/kc-goods-seed-preview.sql.
--
-- Метрики (категория «Сделки», тройки перв./повт./все, период — по дате создания, как «Кол-во сделок»):
--   *_kc_goods_match_count — сделок, где товар КЦ-категории есть (служебная);
--   *_kc_goods_base_count  — сделок с товарами (products непуст) — знаменатель (служебная);
--   *_kc_goods_empty_count — сделок без товаров (служебная, подпись «N без товаров»);
--   *_kc_goods_pct         — «Товары КЦ в сделке», % = match / base × 100 (видимая).
--
-- БД: monolitika (и metrics, и sa.* — одна БД с 03.11). Накат — под monolitik; гранты — по образцу 302.
-- Идемпотентна: таблица IF NOT EXISTS, сид — только если таблица пуста, метрики — ON CONFLICT.
-- Откат: DROP TABLE kc_goods_map; DELETE FROM metrics WHERE id LIKE '%kc_goods_%';

CREATE TABLE IF NOT EXISTS kc_goods_map (
  id               bigserial PRIMARY KEY,
  product_group_id bigint NOT NULL,
  head_group_id    bigint NOT NULL,
  name_pattern     text,
  source           text NOT NULL DEFAULT 'auto',
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       text
);
-- Пара без уточнения — одна; с уточнением — по одной строке на текст уточнения.
CREATE UNIQUE INDEX IF NOT EXISTS kc_goods_map_pair
  ON kc_goods_map (product_group_id, head_group_id, COALESCE(name_pattern, ''));
CREATE INDEX IF NOT EXISTS kc_goods_map_head ON kc_goods_map (head_group_id);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM kc_goods_map) THEN
    RAISE NOTICE 'kc_goods_map уже заполнена — сид пропущен';
    RETURN;
  END IF;

  WITH lines AS (
    SELECT d.product_group_id AS pg_id,
           (p->>'head_group_id')::bigint AS hg_id,
           d.deal_id
      FROM sa.deals d
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(d.products) = 'array' THEN d.products ELSE '[]'::jsonb END) p
     WHERE d.created_at >= now() - interval '12 months'
       AND d.product_group_id IS NOT NULL
       AND p->>'head_group_id' ~ '^[0-9]+$'
  ),
  hg AS (   -- название группы — из самих позиций (справочник не нужен)
    SELECT (p->>'head_group_id')::bigint AS hg_id, max(p->>'head_group_name') AS hg_name
      FROM sa.deals d
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(d.products) = 'array' THEN d.products ELSE '[]'::jsonb END) p
     WHERE d.created_at >= now() - interval '12 months' AND p->>'head_group_id' ~ '^[0-9]+$'
     GROUP BY 1
  ),
  agg AS (SELECT pg_id, hg_id, count(DISTINCT deal_id) AS n FROM lines GROUP BY 1, 2),
  -- знаменатель доли — сделки категории с товарами (хоть одна позиция с группой)
  cat AS (SELECT pg_id, count(DISTINCT deal_id) AS cat_deals FROM lines GROUP BY 1),
  named AS (
    SELECT a.*, c.cat_deals, pg.name AS pg_name, hg.hg_name,
           (pg.name ~* '^\s*(вывоз|услуг|аренд|доставк|перевоз)') AS pg_is_service,
           (a.hg_id IN (95, 101, 181, 344, 571)
             OR lower(btrim(hg.hg_name)) IN ('перевозка', 'аренда спецтехники', 'служебная', 'ошибка', 'разное', 'для логистов')
           ) AS hg_is_service
      FROM agg a JOIN cat c ON c.pg_id = a.pg_id
      JOIN sa.product_groups pg ON pg.id = a.pg_id
      LEFT JOIN hg ON hg.hg_id = a.hg_id
  ),
  ranked AS (
    SELECT e.*,
           e.n::numeric / NULLIF(e.cat_deals, 0) AS share,
           row_number() OVER (PARTITION BY e.pg_id ORDER BY e.n DESC, e.hg_id) AS rn
      FROM named e
     WHERE NOT e.hg_is_service OR e.pg_is_service
  ),
  picked AS (
    SELECT pg_id, hg_id FROM ranked
     WHERE rn = 1
        -- вторая/третья группа — только если она не ГЛАВНАЯ у другой категории: «Песок» в сделках
        -- «Щебня» — сопутствующий товар, а не щебень (иначе сделка с одним песком посчиталась бы «есть»).
        OR (rn <= 3 AND share >= 0.30
            AND hg_id NOT IN (SELECT r2.hg_id FROM ranked r2 WHERE r2.rn = 1 AND r2.pg_id <> ranked.pg_id))
        OR position(lower(btrim(hg_name)) IN lower(pg_name)) = 1
  )
  INSERT INTO kc_goods_map (product_group_id, head_group_id, source)
  SELECT DISTINCT pg_id, hg_id, 'auto' FROM picked
  ON CONFLICT DO NOTHING;

  -- Утеплители: одна группа позиций на несколько категорий → уточнение по названию позиции.
  -- Ключевые слова — части названий; список правится на странице /kc-goods-map.
  WITH ins AS (
    SELECT m.id, m.product_group_id, m.head_group_id,
           CASE
             WHEN pg.name ~* '(эппс|экструд|xps)' THEN 'эппс|xps|экструд|пеноплэкс|пеноплекс|техноплекс|carbon|карбон|primaplex|примаплекс'
             WHEN pg.name ~* '(минерал|ват|базальт)' THEN 'вата|ватн|минплит|минерал|базальт|каменн|rockwool|роквул|isover|изовер|knauf|кнауф|урса|ursa|paroc|парок|техноблок|технолайт|роклайт|теплорок|ecover|эковер|линеррок'
             WHEN pg.name ~* '(пенопласт|ппс|пенополистирол)' THEN 'пенопласт|ппс|eps|пенополистирол'
           END AS kw
      FROM kc_goods_map m
      JOIN sa.product_groups pg ON pg.id = m.product_group_id
     WHERE pg.name ~* 'утепл|ват|эппс|ппс|пенопласт|пенополистирол'
       AND m.head_group_id IN (
         SELECT DISTINCT (p->>'head_group_id')::bigint
           FROM sa.deals d
           CROSS JOIN LATERAL jsonb_array_elements(
             CASE WHEN jsonb_typeof(d.products) = 'array' THEN d.products ELSE '[]'::jsonb END) p
          WHERE d.created_at >= now() - interval '12 months'
            AND p->>'head_group_id' ~ '^[0-9]+$'
            AND p->>'head_group_name' ~* 'теплоизол|утепл')
  )
  UPDATE kc_goods_map m SET name_pattern = ins.kw
    FROM ins WHERE ins.id = m.id AND ins.kw IS NOT NULL;
END $$;

-- ── Метрики каталога ─────────────────────────────────────────────────────────
INSERT INTO metrics (id, name_ru, name_short_ru, metric_type, data_type, source,
  agg_fn, agg_field, date_field, filters, tags, is_core, is_active, is_hidden_in_ui,
  is_test, decimal_places, aggregation_fn, fill_ok, calc_ok, is_collect_ok, is_calc_ok,
  category, sort_order, description)
VALUES
  ('primary_kc_goods_match_count', 'Товары КЦ: есть в сделке (перв.)', 'КЦ есть (перв.)', 'collected', 'int', 'deals',
   'count_distinct', 'deal_id', 'created_at',
   '[{"op":"eq","field":"funnel_type","value":"primary"},{"op":"eq","field":"_kc_goods_match","value":""}]'::jsonb,
   '{deals,quality,primary}', false, true, true, false, 0, 'sum', false, false, true, false, 'Сделки', 122,
   'Служебная (числитель «Товары КЦ в сделке»): созданные в периоде сделки первичных воронок, где есть хотя бы одна позиция товарной группы, сопоставленной с КЦ-категорией сделки (/kc-goods-map).'),
  ('repeat_kc_goods_match_count', 'Товары КЦ: есть в сделке (повт.)', 'КЦ есть (повт.)', 'collected', 'int', 'deals',
   'count_distinct', 'deal_id', 'created_at',
   '[{"op":"eq","field":"funnel_type","value":"repeat"},{"op":"eq","field":"_kc_goods_match","value":""}]'::jsonb,
   '{deals,quality,repeat}', false, true, true, false, 0, 'sum', false, false, true, false, 'Сделки', 123,
   'Служебная (числитель «Товары КЦ в сделке (повт.)»).'),
  ('kc_goods_match_count', 'Товары КЦ: есть в сделке (все)', 'КЦ есть (все)', 'collected', 'int', 'deals',
   'count_distinct', 'deal_id', 'created_at',
   '[{"op":"eq","field":"_kc_goods_match","value":""}]'::jsonb,
   '{deals,quality}', false, true, true, false, 0, 'sum', false, false, true, false, 'Сделки', 124,
   'Служебная (числитель «Товары КЦ в сделке (все)»).'),
  ('primary_kc_goods_base_count', 'Товары КЦ: сделок с товарами (перв.)', 'С товарами (перв.)', 'collected', 'int', 'deals',
   'count_distinct', 'deal_id', 'created_at',
   '[{"op":"eq","field":"funnel_type","value":"primary"},{"op":"is_not_null","field":"products","value":""}]'::jsonb,
   '{deals,quality,primary}', false, true, true, false, 0, 'sum', false, false, true, false, 'Сделки', 125,
   'Служебная (знаменатель «Товары КЦ в сделке»): созданные в периоде сделки первичных воронок с непустым списком товаров.'),
  ('repeat_kc_goods_base_count', 'Товары КЦ: сделок с товарами (повт.)', 'С товарами (повт.)', 'collected', 'int', 'deals',
   'count_distinct', 'deal_id', 'created_at',
   '[{"op":"eq","field":"funnel_type","value":"repeat"},{"op":"is_not_null","field":"products","value":""}]'::jsonb,
   '{deals,quality,repeat}', false, true, true, false, 0, 'sum', false, false, true, false, 'Сделки', 126,
   'Служебная (знаменатель «Товары КЦ в сделке (повт.)»).'),
  ('kc_goods_base_count', 'Товары КЦ: сделок с товарами (все)', 'С товарами (все)', 'collected', 'int', 'deals',
   'count_distinct', 'deal_id', 'created_at',
   '[{"op":"is_not_null","field":"products","value":""}]'::jsonb,
   '{deals,quality}', false, true, true, false, 0, 'sum', false, false, true, false, 'Сделки', 127,
   'Служебная (знаменатель «Товары КЦ в сделке (все)»).'),
  ('primary_kc_goods_empty_count', 'Товары КЦ: сделок без товаров (перв.)', 'Без товаров КЦ (перв.)', 'collected', 'int', 'deals',
   'count_distinct', 'deal_id', 'created_at',
   '[{"op":"eq","field":"funnel_type","value":"primary"},{"op":"is_null","field":"products","value":""}]'::jsonb,
   '{deals,quality,primary}', false, true, true, false, 0, 'sum', false, false, true, false, 'Сделки', 128,
   'Служебная (подпись «N без товаров» под «Товары КЦ в сделке»): созданные в периоде сделки первичных воронок с пустым списком товаров — любая сумма (в отличие от «Без товаров», где ещё и сумма 0).'),
  ('repeat_kc_goods_empty_count', 'Товары КЦ: сделок без товаров (повт.)', 'Без товаров КЦ (повт.)', 'collected', 'int', 'deals',
   'count_distinct', 'deal_id', 'created_at',
   '[{"op":"eq","field":"funnel_type","value":"repeat"},{"op":"is_null","field":"products","value":""}]'::jsonb,
   '{deals,quality,repeat}', false, true, true, false, 0, 'sum', false, false, true, false, 'Сделки', 129,
   'Служебная (подпись «N без товаров» под «Товары КЦ в сделке (повт.)»).'),
  ('kc_goods_empty_count', 'Товары КЦ: сделок без товаров (все)', 'Без товаров КЦ (все)', 'collected', 'int', 'deals',
   'count_distinct', 'deal_id', 'created_at',
   '[{"op":"is_null","field":"products","value":""}]'::jsonb,
   '{deals,quality}', false, true, true, false, 0, 'sum', false, false, true, false, 'Сделки', 130,
   'Служебная (подпись «N без товаров» под «Товары КЦ в сделке (все)»).')
ON CONFLICT (id) DO UPDATE SET
  name_ru = EXCLUDED.name_ru, name_short_ru = EXCLUDED.name_short_ru,
  filters = EXCLUDED.filters, category = EXCLUDED.category, tags = EXCLUDED.tags,
  sort_order = EXCLUDED.sort_order, is_active = EXCLUDED.is_active,
  is_hidden_in_ui = EXCLUDED.is_hidden_in_ui, description = EXCLUDED.description;

INSERT INTO metrics (id, name_ru, name_short_ru, metric_type, data_type, formula,
  dependencies, tags, is_core, is_active, is_hidden_in_ui, is_test, decimal_places,
  aggregation_fn, fill_ok, calc_ok, is_collect_ok, is_calc_ok, category, sort_order, description, human_description)
VALUES
  ('primary_kc_goods_pct', 'Товары КЦ в сделке (перв.)', 'Товары КЦ (перв.)', 'calculated', 'percent',
   '[primary_kc_goods_match_count] / [primary_kc_goods_base_count] * 100',
   ARRAY['primary_kc_goods_match_count', 'primary_kc_goods_base_count', 'primary_kc_goods_empty_count'],
   '{deals,quality,primary}', false, true, false, false, 1, 'avg', false, true, false, true, 'Сделки', 131,
   'Доля созданных в периоде сделок (первичные воронки) с товарами, где среди позиций есть товар КЦ-категории сделки. Сопоставление «категория КЦ → группы товаров» — /kc-goods-map.',
   'Из сделок, созданных в периоде и имеющих товары, — в скольких есть хотя бы одна позиция КЦ-категории сделки (например, у сделки «Щебень…» — позиция группы «Щебень»). Ячейка: «38 из 47 · 81 %», ниже — сколько сделок без товаров (они не считаются ни совпадением, ни расхождением). Отдел и «Итого» — сумма числителей и знаменателей, а не среднее процентов. Какие группы товаров считаются товаром категории — страница «Товары КЦ: соответствия».'),
  ('repeat_kc_goods_pct', 'Товары КЦ в сделке (повт.)', 'Товары КЦ (повт.)', 'calculated', 'percent',
   '[repeat_kc_goods_match_count] / [repeat_kc_goods_base_count] * 100',
   ARRAY['repeat_kc_goods_match_count', 'repeat_kc_goods_base_count', 'repeat_kc_goods_empty_count'],
   '{deals,quality,repeat}', false, true, false, false, 1, 'avg', false, true, false, true, 'Сделки', 132,
   'То же для повторных воронок.',
   'Из сделок повторных воронок, созданных в периоде и имеющих товары, — в скольких есть хотя бы одна позиция КЦ-категории сделки. Ячейка: «X из Y · %», ниже — сделки без товаров.'),
  ('kc_goods_pct', 'Товары КЦ в сделке (все)', 'Товары КЦ (все)', 'calculated', 'percent',
   '[kc_goods_match_count] / [kc_goods_base_count] * 100',
   ARRAY['kc_goods_match_count', 'kc_goods_base_count', 'kc_goods_empty_count'],
   '{deals,quality}', false, true, false, false, 1, 'avg', false, true, false, true, 'Сделки', 133,
   'То же по всем воронкам.',
   'Из всех сделок, созданных в периоде и имеющих товары, — в скольких есть хотя бы одна позиция КЦ-категории сделки. Ячейка: «X из Y · %», ниже — сделки без товаров.')
ON CONFLICT (id) DO UPDATE SET
  name_ru = EXCLUDED.name_ru, name_short_ru = EXCLUDED.name_short_ru, formula = EXCLUDED.formula,
  dependencies = EXCLUDED.dependencies, category = EXCLUDED.category, tags = EXCLUDED.tags,
  sort_order = EXCLUDED.sort_order, is_active = EXCLUDED.is_active,
  description = EXCLUDED.description, human_description = EXCLUDED.human_description;

-- ── Гранты (миграции катит суперпользователь — без них роль приложения получит 500) ──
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
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON kc_goods_map TO %I', r.grantee);
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE kc_goods_map_id_seq TO %I', r.grantee);
    ELSE
      EXECUTE format('GRANT SELECT ON kc_goods_map TO %I', r.grantee);
    END IF;
    RAISE NOTICE 'grants → % (на repeat_kanban_events: %)', r.grantee, r.privs;
  END LOOP;
END $$;

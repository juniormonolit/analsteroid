-- Индекс по дате подтверждённой брони (задача 08.12, ускорение отчётов, этап 2).
-- Целевая БД — monolitika (YC), схема sa, таблица sa.deals.
--
-- У reserved_at/sold_at/delivered_at/lost_at частичные индексы есть, у confirmed_at — нет:
-- EXPLAIN на проде 08.12 — Parallel Seq Scan по 282 тыс. сделок ради 78 строк недели
-- (100–320 мс). Бьёт по основному запросу отчётов (кандидаты по confirmed_at) и по
-- «Доле прозвона подтв. броней» (два запроса на каждый период).
--
-- CONCURRENTLY — запускать отдельным файлом, не внутри транзакции с другими миграциями.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_deals_confirmed_at
  ON sa.deals (confirmed_at)
  WHERE confirmed_at IS NOT NULL;

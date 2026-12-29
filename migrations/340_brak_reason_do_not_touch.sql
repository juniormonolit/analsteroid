-- 340: причина брака «НЕ ТРОГАТЬ — запрещено» (Будковский 29.12: «если сделка закрыта именно как НЕ ТРОГАТЬ, то в монолитике
-- закрывается только сама задача, никак не меняя стадию сделки»). Только расширяет список значений.
-- БД: system. Идемпотентна.
ALTER TABLE customer_marks DROP CONSTRAINT IF EXISTS customer_marks_reason_check;
ALTER TABLE customer_marks ADD CONSTRAINT customer_marks_reason_check
  CHECK (reason IN ('nothing_needed', 'competitor', 'negative', 'other', 'no_objects', 'expensive', 'failed_client', 'do_not_touch'));
ALTER TABLE customer_mark_history DROP CONSTRAINT IF EXISTS customer_mark_history_reason_check;
ALTER TABLE customer_mark_history ADD CONSTRAINT customer_mark_history_reason_check
  CHECK (reason IN ('nothing_needed', 'competitor', 'negative', 'other', 'no_objects', 'expensive', 'failed_client', 'do_not_touch'));

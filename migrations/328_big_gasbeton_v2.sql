-- 328: «Большой чек по газобетону», схема v2 (владелец 15.12, features/big-deals-kanban/gasbeton/):
--   шаг 1 — новая задача БЧ (≥ 250 000 ₽, основная группа «Газобетон») → задача Задачника МЕНЕДЖЕРУ сделки «Укажите адрес
--           объекта» (срок — 2 рабочих часа) + сообщение бота менеджеру; закрыть её можно только с адресом (не «Париж»);
--   шаг 2 — менеджер закрыл с адресом → задача отделу «Газобетон» (как в v1) с адресом + сообщение исполнителю.
-- Отметки схемы v1 (задача отделу сразу, 14.12 → выкатка v2) получают scheme = 'v1' и не трогаются; v2 — только задачи БЧ,
-- созданные после v2_since (= момент наката этой миграции; нет — ставит первый тик новой версии).
-- Пока работает старая версия кода, она пишет отметки без scheme → DEFAULT 'v1' (её задачи новая версия не трогает).
-- Новых таблиц нет — права на big_gasbeton_marks выданы в 327.
-- Настройки (tasker_settings 'big_gasbeton'): manager_hours (срок менеджеру, рабочих часов), work_from / work_to (рабочий день
-- МСК для срока + производственный календарь), v2_since. Остальное (порог, группа, люди, 17:50) — как в 327.
-- БД: monolitika (systemDb), накат — под monolitik. Идемпотентна.
-- Откат: ALTER TABLE big_gasbeton_marks DROP COLUMN scheme, DROP COLUMN manager_task_id, DROP COLUMN manager_bitrix_id,
--        DROP COLUMN manager_notify_state, DROP COLUMN address, DROP COLUMN address_at, DROP COLUMN address_by;
--        UPDATE tasker_settings SET value = value - 'v2_since' - 'manager_hours' - 'work_from' - 'work_to' WHERE key = 'big_gasbeton';

ALTER TABLE big_gasbeton_marks
  ADD COLUMN IF NOT EXISTS scheme               text NOT NULL DEFAULT 'v1',
  ADD COLUMN IF NOT EXISTS manager_task_id      bigint,       -- tasker_tasks.id задачи «Укажите адрес объекта» (маркер TSK-bga<id БЧ>)
  ADD COLUMN IF NOT EXISTS manager_bitrix_id    text,
  ADD COLUMN IF NOT EXISTS manager_notify_state text,
  ADD COLUMN IF NOT EXISTS address              text,         -- адрес объекта от менеджера
  ADD COLUMN IF NOT EXISTS address_at           timestamptz,
  ADD COLUMN IF NOT EXISTS address_by           text;

ALTER TABLE big_gasbeton_marks DROP CONSTRAINT IF EXISTS big_gasbeton_marks_scheme_check;
ALTER TABLE big_gasbeton_marks ADD CONSTRAINT big_gasbeton_marks_scheme_check CHECK (scheme IN ('v1', 'v2'));
ALTER TABLE big_gasbeton_marks DROP CONSTRAINT IF EXISTS big_gasbeton_marks_manager_notify_check;
ALTER TABLE big_gasbeton_marks ADD CONSTRAINT big_gasbeton_marks_manager_notify_check
  CHECK (manager_notify_state IS NULL OR manager_notify_state IN ('sent', 'disabled', 'failed'));
-- Шаг 2 ищет отметки с адресом без задачи отделу.
CREATE INDEX IF NOT EXISTS big_gasbeton_marks_addressed_idx ON big_gasbeton_marks (address_at)
  WHERE scheme = 'v2' AND address IS NOT NULL;

UPDATE tasker_settings
   SET value = value || jsonb_build_object(
         'v2_since', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
         'manager_hours', 2, 'work_from', '09:00', 'work_to', '18:00'),
       updated_at = now()
 WHERE key = 'big_gasbeton' AND value->>'v2_since' IS NULL;

UPDATE bot_channels
   SET description = 'Большой чек по газобетону (новая задача БЧ от 250 000 ₽, основная группа «Газобетон»): менеджеру сделки — «укажите адрес объекта» со ссылкой на задачу; после адреса исполнителю отдела «Газобетон» (сейчас Лемантович) — «Новый большой чек по газобетону»: адрес, клиент, сумма, менеджер, ссылка. Порог, группа и люди — tasker_settings big_gasbeton. Пишет только им.'
 WHERE key = 'big_gasbeton';

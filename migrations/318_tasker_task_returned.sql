-- 318: Задачник — «На доработку» (правка владельца/РОПов 07.12: «в задачнике должно быть ждёт контроля, выполнено и
-- на доработку; в выполнено переводит РОП, когда принимает задачу»).
--  tasker_tasks.returned_at / returned_by / return_comment — РОП вернул задачу («Вернуть»/«Возобновить» в Задачнике или
--    «Вернуть на доработку» прямо в Битриксе: 4 → 1/2/3). Пока исполнитель снова не сдал (4) или задачу не закрыли (5/7),
--    она в колонке «На доработку»; комментарий РОПа виден на карточке.
-- БД: monolitika (systemDb), под monolitik. Только новые колонки существующей таблицы — гранты уже есть. Идемпотентна.
-- Откат: ALTER TABLE tasker_tasks DROP COLUMN returned_at, DROP COLUMN returned_by, DROP COLUMN return_comment;

ALTER TABLE tasker_tasks ADD COLUMN IF NOT EXISTS returned_at timestamptz;
ALTER TABLE tasker_tasks ADD COLUMN IF NOT EXISTS returned_by text;
ALTER TABLE tasker_tasks ADD COLUMN IF NOT EXISTS return_comment text;

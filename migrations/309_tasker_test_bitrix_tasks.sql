-- Тест после обучения ставится ЗАДАЧЕЙ Битрикса (просьба тренера Будковского 01.12: «чтобы он ставился как
-- задача, и РОП соисполнителем»). Раньше назначение теста уходило только сообщением бота.
-- Исполнитель — менеджер, соисполнитель — его РОП, постановщик — тренер занятия (или тренер из настроек),
-- проект — группа Задачника. Задача закрывается сама, когда менеджер отправил тест (комментарий с баллом).
-- Новых таблиц нет — только колонки в tasker_test_assignments (300), гранты не нужны.
-- БД system (monolitika), применять под monolitik.

ALTER TABLE tasker_test_assignments
  ADD COLUMN IF NOT EXISTS bitrix_task_id   bigint,
  ADD COLUMN IF NOT EXISTS task_error       text,
  ADD COLUMN IF NOT EXISTS task_attempts    integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS task_closed_at   timestamptz;

-- Тик ретраев: назначения без задачи.
CREATE INDEX IF NOT EXISTS tasker_test_assignments_no_task_idx
  ON tasker_test_assignments (assigned_at) WHERE bitrix_task_id IS NULL AND cancelled_at IS NULL;

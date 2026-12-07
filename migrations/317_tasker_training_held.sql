-- 317: Задачник — групповое обучение (правка владельца 07.12): «Будковскому поставили 10 задач, 2 РОПа, на одно обучение —
-- тренер в общей карточке отмечает присутствовавших, жмёт „Проведено“ → все задачи отмеченных закрываются успешно,
-- неотмеченные выделяются».
--  tasker_training_events.held_at / held_by — «Проведено» (когда и кто). Повторное нажатие досинхронизирует задачи.
--  tasker_training_events.merged_into — занятие слито в другое кнопкой «Объединить» (записи и задачи переехали, это — отменено).
--  tasker_tasks.training_missed_at / training_missed_event_id — менеджер НЕ был на занятии: задача не закрыта, отвязана от
--    прошедшего занятия (снова в очереди тренера на следующее), на карточке — «не был на обучении».
-- БД: monolitika (systemDb), под monolitik. Только новые колонки существующих таблиц — гранты таблиц уже есть. Идемпотентна.
-- Откат: ALTER TABLE tasker_training_events DROP COLUMN held_at, DROP COLUMN held_by, DROP COLUMN merged_into;
--        ALTER TABLE tasker_tasks DROP COLUMN training_missed_at, DROP COLUMN training_missed_event_id;

ALTER TABLE tasker_training_events ADD COLUMN IF NOT EXISTS held_at timestamptz;
ALTER TABLE tasker_training_events ADD COLUMN IF NOT EXISTS held_by text;
ALTER TABLE tasker_training_events ADD COLUMN IF NOT EXISTS merged_into bigint;

ALTER TABLE tasker_tasks ADD COLUMN IF NOT EXISTS training_missed_at timestamptz;
ALTER TABLE tasker_tasks ADD COLUMN IF NOT EXISTS training_missed_event_id bigint;

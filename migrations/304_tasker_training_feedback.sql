-- 304: Задачник — комментарий тренера по менеджеру в занятии (Будковский 30.11: «добавлять обратную связь по
-- менеджеру, если она есть»). Текст рядом с «Был / Не был» в карточке занятия; видят тренер, РОП менеджера
-- (кто видит запись) и карточка менеджера (история обучений). Менеджеру в ЛК не показывается.
-- БД: monolitika (systemDb). Накат — под monolitik. Идемпотентна. Гранты не нужны (таблица уже выдана).
-- Откат: ALTER TABLE tasker_training_enrollments DROP COLUMN trainer_feedback, DROP COLUMN feedback_by, DROP COLUMN feedback_at;
ALTER TABLE tasker_training_enrollments
  ADD COLUMN IF NOT EXISTS trainer_feedback text,
  ADD COLUMN IF NOT EXISTS feedback_by      uuid,
  ADD COLUMN IF NOT EXISTS feedback_at      timestamptz;

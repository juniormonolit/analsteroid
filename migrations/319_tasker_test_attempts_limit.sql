-- 319: Задачник — тесты: число попыток (правка РОПа 07.12: «добавить количество попыток для сдачи теста, пока по
-- умолчанию 1»). tasker_tests.max_attempts — сколько раз менеджер может сдавать сам (1–5), пока не сдал; пересдачи,
-- которые разрешает тренер (tasker_test_assignments.retakes_allowed), — сверх этого. Засчитывается лучшая попытка.
-- Настройка теста, не версии: меняется сразу для всех назначений (как «аттестационный»).
-- БД: monolitika (systemDb), под monolitik. Только новая колонка существующей таблицы — гранты уже есть. Идемпотентна.
-- Откат: ALTER TABLE tasker_tests DROP COLUMN max_attempts;

ALTER TABLE tasker_tests ADD COLUMN IF NOT EXISTS max_attempts integer NOT NULL DEFAULT 1;
DO $$ BEGIN
  ALTER TABLE tasker_tests ADD CONSTRAINT tasker_tests_max_attempts_chk CHECK (max_attempts BETWEEN 1 AND 5);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 322: Задачник — тесты: пересдача «до сдачи» (просьба РОПа Осипова 08.12: «пересдачу теста менеджером до тех пор,
-- пока не сдаст»). max_attempts = 0 — без лимита своих попыток: пока ни одна не сдана, можно начать ещё одну;
-- после сдачи — стоп. Задача Битрикса закрывается только когда тест сдан.
-- 1) tasker_tests.max_attempts: CHECK 1–5 (319) → 0–5.
-- 2) tasker_test_assignments.max_attempts — попытки, выбранные РОПом при назначении (NULL = как в тесте).
--    Нужна, потому что РОП назначает тесты, но править настройки теста может только тренер.
-- БД: monolitika (systemDb), под monolitik. Только колонки существующих таблиц — гранты уже есть. Идемпотентна.
-- Откат: ALTER TABLE tasker_test_assignments DROP COLUMN max_attempts;
--        UPDATE tasker_tests SET max_attempts = 5 WHERE max_attempts = 0;
--        ALTER TABLE tasker_tests DROP CONSTRAINT tasker_tests_max_attempts_chk,
--          ADD CONSTRAINT tasker_tests_max_attempts_chk CHECK (max_attempts BETWEEN 1 AND 5);

ALTER TABLE tasker_tests DROP CONSTRAINT IF EXISTS tasker_tests_max_attempts_chk;
ALTER TABLE tasker_tests ADD CONSTRAINT tasker_tests_max_attempts_chk CHECK (max_attempts BETWEEN 0 AND 5);

ALTER TABLE tasker_test_assignments ADD COLUMN IF NOT EXISTS max_attempts integer;
DO $$ BEGIN
  ALTER TABLE tasker_test_assignments ADD CONSTRAINT tasker_test_assignments_max_attempts_chk
    CHECK (max_attempts IS NULL OR max_attempts BETWEEN 0 AND 5);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

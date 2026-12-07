-- 320: автопостановка задач повторки по минимуму (ТЗ 07.12, п. 10; владелец: «если у менеджера меньше 5 задач
-- по повторке, создать автозадачу по самому сладкому пирожочку»; пилот — отдел Осипова, РОП Bitrix 1860).
-- БД: system (monolitika). Идемпотентна.
--
-- 1) repeat_task_queue.source: manual — позицию поставил РОП; auto — автопостановка (features/repeat-kanban/
--    engine/autoIssue.ts). Автозадача проходит через ту же таблицу (общий дневной счётчик, вкладка «Очередь»).
-- 2) Настройка auto_issue в repeat_kanban_settings: { departments: [{ ropId, enabled, minTasks, dailyLimit, templateId }] }.
--    Пилот: отдел 1860 включён, минимум 5, не больше 3 автозадач+очереди в день на менеджера. Уже заданную — не трогаем.
--
-- Таблицы уже существуют (237, 233) — права роли приложения на них есть, новых GRANT не нужно.
-- Откат: ALTER TABLE repeat_task_queue DROP COLUMN source; DELETE FROM repeat_kanban_settings WHERE key = 'auto_issue';

ALTER TABLE repeat_task_queue ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'manual';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'repeat_task_queue_source_chk') THEN
    ALTER TABLE repeat_task_queue ADD CONSTRAINT repeat_task_queue_source_chk CHECK (source IN ('manual', 'auto'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS repeat_task_queue_auto_idx ON repeat_task_queue (manager_id, issued_at) WHERE source = 'auto';

INSERT INTO repeat_kanban_settings (key, value, updated_at, updated_by)
VALUES ('auto_issue', '{"departments":[{"ropId":"1860","enabled":true,"minTasks":5,"dailyLimit":3,"templateId":null}]}'::jsonb, now(), 'migration 320')
ON CONFLICT (key) DO NOTHING;

-- 331: «Задачник» — «Задача РОПу» (отзыв руководителей 17.12: «ставить задачу чисто на РОПа… не надо даже выбора
-- менеджеров», «длительность, срок — убрать», «ставить через „Назначить“, как в БЧ»).
--   kind = 'rop': исполнитель и «человек задачи» — РОП (manager_bitrix_id = rop_bitrix_id = executor_bitrix_id),
--   менеджеров нет; без замера и вердикта; TASK_CONTROL=Y — принимает постановщик. metric_id — выбранный показатель
--   (по желанию, цифры отдела РОПа в описании) или служебная тема 'rop'.
-- Служебная тема 'rop' (tasker_metrics, kind/grp = 'rop'): только шаблоны текста «Что сделать» в конструкторе
-- «Задачник → Шаблоны», как тема 'deal' у задач по сделке (289); в формах показателей не предлагается.
-- Новых таблиц нет — права на tasker_tasks / tasker_metrics / tasker_templates уже выданы (274/280).
-- БД: monolitika (systemDb). Накат — под monolitik. Идемпотентна.
-- Откат: DELETE FROM tasker_tasks WHERE kind = 'rop'; DELETE FROM tasker_templates WHERE metric_id = 'rop';
--        DELETE FROM tasker_metrics WHERE id = 'rop'; вернуть CHECK из 289.

ALTER TABLE tasker_metrics DROP CONSTRAINT IF EXISTS tasker_metrics_kind_check;
ALTER TABLE tasker_metrics ADD CONSTRAINT tasker_metrics_kind_check CHECK (
  (kind = 'metric' AND product_group_id IS NULL AND pg_measure IS NULL)
  OR (kind = 'product_group' AND product_group_id IS NOT NULL AND pg_measure IN ('amount', 'share'))
  OR (kind IN ('deal', 'rop') AND product_group_id IS NULL AND pg_measure IS NULL));

ALTER TABLE tasker_metrics DROP CONSTRAINT IF EXISTS tasker_metrics_grp_check;
ALTER TABLE tasker_metrics ADD CONSTRAINT tasker_metrics_grp_check
  CHECK (grp IN ('conversion', 'check', 'activity', 'repeat', 'product', 'deal', 'rop'));

INSERT INTO tasker_metrics (id, label, grp, higher_is_better, format, tag, sort_order, kind)
VALUES ('rop', 'Задача РОПу', 'rop', true, 'number', 'Задача РОПу', 910, 'rop')
ON CONFLICT (id) DO NOTHING;

INSERT INTO tasker_templates (metric_id, title, body, sort_order) VALUES
  ('rop', 'Проседает показатель отдела', 'Показатель отдела ниже нормы. Разобрать причину по менеджерам (у кого просело и почему), провести с ними разбор и прислать план: что делаем, с кем, к какому сроку. Итог — коротко в отчёте по задаче.', 10),
  ('rop', 'Проседают продажи товарной группы', 'Продажи товарной группы в отделе проседают. Выяснить причину (цена, наличие, менеджеры не предлагают), дать менеджерам задачу на допродажу группы и прислать план с цифрами.', 20)
ON CONFLICT (metric_id, title) DO NOTHING;

ALTER TABLE tasker_tasks DROP CONSTRAINT IF EXISTS tasker_tasks_kind_check;
ALTER TABLE tasker_tasks ADD CONSTRAINT tasker_tasks_kind_check
  CHECK (kind IN ('theory', 'practice', 'deal', 'rop'));

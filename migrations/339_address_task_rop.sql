-- 22.12: РОП закрывает задачу «Укажите адрес объекта» (БЧ газобетон) за менеджера — новым задачам РОПа ставит
-- gasbeton/job.ts, здесь — уже поставленным и ещё открытым. Повторный запуск безопасен.
UPDATE tasker_tasks t
   SET rop_bitrix_id = o.rop, rop_name = o.rop_name, updated_at = now()
  FROM (SELECT DISTINCT ON (manager_bitrix_user_id) manager_bitrix_user_id::text AS mgr, rop_bitrix_user_id::text AS rop, rop_name
          FROM sa.org_resolved_hierarchy WHERE is_active AND rop_bitrix_user_id IS NOT NULL
         ORDER BY manager_bitrix_user_id, resolved_at DESC) o
 WHERE t.marker LIKE 'TSK-bga%' AND t.rop_bitrix_id IS NULL AND t.done_at IS NULL AND t.cancelled_at IS NULL
   AND o.mgr = t.manager_bitrix_id AND o.rop <> t.manager_bitrix_id;

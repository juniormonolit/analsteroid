-- 337: роль «Маркетолог» — видит всё, ничего не меняет (владелец 21.12).
--
-- Срез данных: имя роли в FULL_ACCESS_ROLES (lib/org/managerAccess.ts) — вся компания, как у «Администратора».
-- Поэтому is_system = true: переименование роли тихо отняло бы срез (имя — часть контракта), удалять тоже нельзя.
-- «Только чтение»: флаг role.read_only — proxy.ts отвечает 403 на все мутирующие /api, кроме белого списка
-- (lib/auth/readOnly.ts: вход/выход, личные настройки, свои сохранённые виды, читающие POST отчётов).
--
-- Разделы — ЯВНЫЙ список, НЕ джокер section.*: джокер через hasPerm() открыл бы и редакторские разделы.
-- Не выдано (сознательно):
--   section.settings          — «Настройки»: целиком конфигурация (роли, пользователи, боты, экономика);
--   section.employees_edit    — по названию редактирование (даты, логины);
--   section.rop_kanban_pilot  — пилот, выдаётся только персонально трём людям (решение владельца #9625).
-- Новые разделы каталога роли не достаются автоматически — довыдавать в «Настройки → Роли».
--
-- Действия — только «смотровые»: видеть всю компанию на «РОП — сегодня», рейтинг РОПов, подписки сотрудников.
-- Таблиц нет — GRANT не нужен. Повторный прогон безопасен (ON CONFLICT DO NOTHING).

INSERT INTO roles (name, description, is_system, permissions) VALUES
('Маркетолог', 'Маркетолог — видит все разделы и всю компанию, ничего не может изменить (режим просмотра)', true,
 ARRAY[
   'role.read_only',
   'section.sales', 'section.realization', 'section.marketing', 'section.summary', 'section.plans',
   'section.decomposition', 'section.charts', 'section.metrics', 'section.offload', 'section.year_weekly',
   'section.map', 'section.employees', 'section.presentation', 'section.tv', 'section.rop_today',
   'section.rop_stale', 'section.repeat', 'section.product_matrix', 'section.transition_matrix',
   'section.client_tail', 'section.cross_sell', 'section.repeat_kanban', 'section.logist_kanban',
   'section.tasker', 'section.my_tasks', 'section.metric_map', 'section.big_brother', 'section.rating',
   'section.widget_constructor', 'section.dashboard_test', 'section.modules', 'section.marketing_sources',
   'section.kc_goods_map',
   'action.rop_today.full_access', 'action.big_brother_rop', 'action.subscriptions.view_all'
 ])
ON CONFLICT (name) DO NOTHING;

-- Миграция 308: из пяти тем оформления остаются две — «Светлая» (light) и «Тёмная» (dark).
-- Решение владельца 01.12. Обе в дизайне Куликова: «Светлая» — бывшая 'kulikov',
-- «Тёмная» — её новая тёмная пара. Удалены 'classic' и стеклянные 'light'/'dark'/'mono'.
-- Идентификаторы и почему именно 'light'/'dark' — lib/theme.ts.
--
-- БД: system (monolitika, под monolitik). Только данные и ограничение колонки, новых
-- таблиц нет — GRANT не нужен. Идемпотентна: повторный прогон ничего не меняет.
--
-- Перевод сохранённых значений:
--   'dark', 'mono'               → 'dark'  (обе стеклянные тёмные; 'dark' и так 'dark')
--   всё остальное (classic, light, kulikov, NULL — если вдруг) → 'light'
--
-- ПОРЯДОК ВЫКАТКИ: сначала код, потом миграция. Новый код до миграции работает
-- полностью: старые значения из БД молча переводит normalizeTheme(), а пишет только
-- 'light'/'dark', которые разрешены и старым CHECK (миграция 224). Обратный порядок
-- (миграция раньше кода) на несколько минут ломает сохранение темы у старого кода:
-- он шлёт 'kulikov', а новый CHECK его не пустит (PATCH 500, интерфейс покажет ошибку).
--
-- Откат: вернуть CHECK из миграции 224 и DEFAULT 'kulikov'. Сами значения обратно не
-- восстановить (classic/kulikov/light склеены в 'light') — при откате снять дамп
-- SELECT id, theme FROM users до наката.

BEGIN;

UPDATE users SET theme = 'dark'  WHERE theme = 'mono';
UPDATE users SET theme = 'light' WHERE theme IS DISTINCT FROM 'dark' AND theme IS DISTINCT FROM 'light';

ALTER TABLE users ALTER COLUMN theme SET DEFAULT 'light';

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_theme_check;
ALTER TABLE users ADD CONSTRAINT users_theme_check CHECK (theme IN ('light', 'dark'));

COMMENT ON COLUMN users.theme IS
  'Тема оформления: light — «Светлая тема», dark — «Тёмная тема» (обе в дизайне Куликова, с 01.12, миграция 308). Значения и перевод старых — lib/theme.ts.';

COMMIT;

SELECT theme, count(*) FROM users GROUP BY theme ORDER BY theme;

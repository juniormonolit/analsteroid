/**
 * Разовый перевод старых открытых задач Задачника ПО СДЕЛКЕ (созданы до 02.12, без контроля постановщика) и — с 07.12 —
 * любых открытых, где исполнитель сам менеджер (бэкфилл 279; «закрывает только РОП»), на контроль:
 * tasks.task.update TASK_CONTROL=Y (+ ALLOW_CHANGE_DEADLINE=N) и tasker_tasks.task_control = true.
 * ТЗ ai_docs/fresh_docs/tz/2026-12-03_tasker.md п.1 («Старые открытые задачи по сделке переведены на контроль»).
 *
 * ПИШЕТ В БОЕВЫЕ ЗАДАЧИ БИТРИКСА — без --apply только считает кандидатов (dry run). Нужна миграция 316.
 * Запуск — на проде (env приложения: system-БД и BITRIX_WEBHOOK_URL), из корня приложения:
 *   node --experimental-strip-types --import ./scripts/ts-resolve-register.mjs scripts/tasker-control-backfill.ts            # dry run
 *   node --experimental-strip-types --import ./scripts/ts-resolve-register.mjs scripts/tasker-control-backfill.ts --apply    # запись
 * Журнал — JSON в stdout (сколько кандидатов, обновлено, пропущено закрытых, ошибки по задачам); сохранить в WORKLOG.
 * Повторный прогон безопасен: обновлённые уже с task_control = true и в выборку не попадают.
 */
import { backfillDealControl } from '../features/tasker/engine/deadlines.ts';

const apply = process.argv.includes('--apply');
const res = await backfillDealControl({ apply });
console.log(JSON.stringify({ at: new Date().toISOString(), ...res }, null, 2));
if (!apply) console.log(`dry run: ${res.candidates} задач(и) без контроля (по сделке / исполнитель — менеджер). Записать в Битрикс — с --apply.`);
process.exit(res.failed.length ? 1 : 0);

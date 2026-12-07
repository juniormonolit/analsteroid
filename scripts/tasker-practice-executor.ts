/**
 * «Практика» на менеджере — разбор и разовая правка (собрание 07.12, ТЗ ai_docs/fresh_docs/tz/2026-12-07_tasker.md п.1).
 * Логика и случаи — features/tasker/engine/practiceExecutor.ts.
 *
 * Без --apply только читает (tasker_tasks + tasks.task.get) и печатает журнал: сколько открытых практик висит на менеджере,
 * откуда (поставили так / сменили в Битриксе / в Битриксе уже РОП). --apply ПИШЕТ В БОЕВЫЕ ЗАДАЧИ БИТРИКСА (исполнитель →
 * РОП) — только по решению владельца. Запуск — на проде (env приложения), из корня приложения:
 *   node --experimental-strip-types --import ./scripts/ts-resolve-register.mjs scripts/tasker-practice-executor.ts            # разбор
 *   node --experimental-strip-types --import ./scripts/ts-resolve-register.mjs scripts/tasker-practice-executor.ts --apply    # правка
 * Журнал — JSON в stdout (имена и ID сотрудников, без данных клиентов); итог — в WORKLOG. Повтор безопасен: поправленные
 * в выборку больше не попадают.
 */
import { auditPracticeOnManager } from '../features/tasker/engine/practiceExecutor.ts';

const apply = process.argv.includes('--apply');
const res = await auditPracticeOnManager({ apply });
console.log(JSON.stringify({ at: new Date().toISOString(), ...res }, null, 2));
if (!apply) console.log(`разбор: ${res.candidates} открытых практик на менеджере ${JSON.stringify(res.byCase)}. Исправить — с --apply (по решению владельца).`);
process.exit(res.failed ? 1 : 0);

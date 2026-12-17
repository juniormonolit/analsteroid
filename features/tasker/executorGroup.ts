// Вкладки Задачника по тому, на ком задача (собрание 17.12): «Менеджеры» / «РОПы» / «Логистика».
// Чистые правила без БД — проверяет scripts/assert-tasker-executor-group.ts (npm run test:tasker).
//
// Кто «на задаче»:
//   • задача по сделке (kind 'deal' и будущие виды на исполнителя) — её исполнитель (нет — менеджер);
//   • «Задача РОПу» / «по товару» (kind 'rop') — «РОПы», исполнитель-логист — «Логистика»;
//   • «Практика»/«Теория» — менеджер, чей показатель подтягиваем. Исполнитель там помощник: РОП разбирает с менеджером,
//     тренер ведёт занятие, — задача всё равно «про менеджера» и остаётся во вкладке «Менеджеры»;
// Куда:
//   • исполнитель или человек на задаче — логист / руководитель логистики (оргструктура логистов) → «Логистика»;
//   • человек на задаче — РОП или директор отдела продаж (оргструктура отделов) → «РОПы» (руководители продаж вместе);
//   • иначе → «Менеджеры».
import type { TaskerGroup, TaskerStatus, TaskerTaskKind } from './types';

export const TASKER_GROUPS = ['managers', 'rops', 'logistics'] as const satisfies readonly TaskerGroup[];
export const TASKER_GROUP_LABELS: Record<TaskerGroup, string> = { managers: 'Менеджеры', rops: 'РОПы', logistics: 'Логистика' };

export interface GroupSets { logistics: ReadonlySet<string>; rops: ReadonlySet<string> }

export function taskGroup(t: { kind: TaskerTaskKind | string | null; managerId: string; executorId: string | null }, sets: GroupSets): TaskerGroup {
  // «Задача РОПу» (331) — «РОПы»: исполнитель РОП / директор отдела / директор по продажам. «Задача по товару» (17.12)
  // на логиста — «Логистика».
  if (t.kind === 'rop') return t.executorId && sets.logistics.has(t.executorId) ? 'logistics' : 'rops';
  const metricKind = t.kind === 'practice' || t.kind === 'theory' || t.kind == null;
  const subject = metricKind ? t.managerId : (t.executorId ?? t.managerId);
  if ((t.executorId && sets.logistics.has(t.executorId)) || sets.logistics.has(subject)) return 'logistics';
  if (sets.rops.has(subject)) return 'rops';
  return 'managers';
}

/**
 * Чей это фильтр «исполнитель во вкладке» (17.12, «хочу выбрать логиста»): человек, по которому задача попала во вкладку.
 *   • «Менеджеры» — менеджер задачи;
 *   • «Логистика» — исполнитель (логист), нет исполнителя — менеджер;
 *   • «РОПы» — РОП на задаче: «Задача РОПу» и «Практика/Теория» — менеджер (сам РОП), по сделке — исполнитель.
 */
export function groupPersonId(t: { kind: TaskerTaskKind | string | null; managerId: string; executorId: string | null }, group: TaskerGroup): string {
  if (group === 'managers' || (t.kind === 'rop' && group === 'rops')) return t.managerId;
  if (group === 'logistics') return t.executorId ?? t.managerId;
  const metricKind = t.kind === 'practice' || t.kind === 'theory' || t.kind == null;
  return metricKind ? t.managerId : (t.executorId ?? t.managerId);
}

/** «Открытая» для счётчика вкладки: новая, в работе, ждёт контроля. */
export const isOpenForCount = (s: TaskerStatus) => s === 'new' || s === 'in_progress' || s === 'review';

/**
 * Вкладка без ?tab=: «Менеджеры»; если все задачи пользователя в одной вкладке — она (логист сразу попадает в
 * «Логистику»). Задач нет — «Менеджеры».
 */
export function defaultGroup(groups: (TaskerGroup | null | undefined)[]): TaskerGroup {
  const seen = new Set(groups.map(g => g ?? 'managers'));
  return seen.size === 1 ? [...seen][0] : 'managers';
}

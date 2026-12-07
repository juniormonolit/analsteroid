// Кто закрывает задачу Задачника (чистые функции — без БД, их проверяет scripts/assert-tasker-control.ts).
import type { TaskerTaskKind } from '../types';

export interface ControlRow {
  kind: TaskerTaskKind | null; task_control?: boolean | null;
  executor_bitrix_id: string | null; creator_bitrix_id: string | null; manager_bitrix_id: string;
}

/** Задача с контролем постановщика: исполнитель завершает → 4 «ждёт контроля» → приёмка. По сделке — всегда
 *  (с 02.12 создаются с TASK_CONTROL='Y'; старые — переводит scripts/tasker-control-backfill.ts); прочие — по флагу 316. */
export const isControlled = (r: Pick<ControlRow, 'kind' | 'task_control'>) => r.kind === 'deal' || !!r.task_control;

/** Исполнитель СДАЁТ задачу на проверку, а не закрывает (правка РОПов 07.12: «задача закрывается только РОПом,
 *  менеджер отмечает результат и ждёт подтверждения»): задача с контролем, где он исполнитель, но не постановщик; и любая,
 *  где исполнитель — сам менеджер (старые задачи бэкфилла 279 без контроля переводятся на контроль при сдаче, patch.ts). */
export function submitsForReview(r: ControlRow, me: string | null): boolean {
  if (!me || me !== r.executor_bitrix_id || me === r.creator_bitrix_id) return false;
  return isControlled(r) || me === r.manager_bitrix_id;
}


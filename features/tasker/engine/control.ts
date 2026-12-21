// Кто закрывает задачу Задачника (чистые функции — без БД, их проверяет scripts/assert-tasker-control.ts).
import type { TaskerStatus, TaskerTaskKind } from '../types';
import { isAddressTaskMarker } from '@/features/big-deals-kanban/gasbeton/rules';

export interface ControlRow {
  kind: TaskerTaskKind | null; task_control?: boolean | null;
  executor_bitrix_id: string | null; creator_bitrix_id: string | null; manager_bitrix_id: string;
  /** Маркер задачи: «Укажите адрес объекта» (БЧ газобетон, TSK-bga…) — по сделке, но без контроля. */
  marker?: string | null;
}

/** Задача с контролем постановщика: исполнитель завершает → 4 «ждёт контроля» → приёмка. По сделке — всегда
 *  (с 02.12 создаются с TASK_CONTROL='Y'; старые — переводит scripts/tasker-control-backfill.ts); прочие — по флагу 316. */
export const isControlled = (r: Pick<ControlRow, 'kind' | 'task_control' | 'marker'>) =>
  (r.kind === 'deal' && !isAddressTaskMarker(r.marker)) || !!r.task_control;

/** Исполнитель СДАЁТ задачу на проверку, а не закрывает (правка РОПов 07.12: «задача закрывается только РОПом,
 *  менеджер отмечает результат и ждёт подтверждения»): задача с контролем, где он исполнитель, но не постановщик; и любая,
 *  где исполнитель — сам менеджер (старые задачи бэкфилла 279 без контроля переводятся на контроль при сдаче, patch.ts). */
export function submitsForReview(r: ControlRow, me: string | null): boolean {
  if (!me || me !== r.executor_bitrix_id || me === r.creator_bitrix_id) return false;
  // «Укажите адрес объекта» (БЧ газобетон, 15.12): менеджер закрывает сам — с адресом; приёмки нет.
  if (isAddressTaskMarker(r.marker)) return false;
  return isControlled(r) || me === r.manager_bitrix_id;
}


/** Работа исполнителя — его и только его (Попов 21.12, задача РОПу 412: «Писать отчёт должен РОП. Я принимаю или отправляю
 *  на доработку»): у задачи с контролем постановщика (и у любой «Задачи РОПу») сдать / завершить, «Что сделано», двигать статус
 *  и дописать отчёт после закрытия может только исполнитель. Постановщик, РОП, директор, суперадмин — принимают или возвращают
 *  (canReviewOf), переносят срок и пишут в чат. Не по сделке: там РОП может завершить сам, не дожидаясь менеджера (02.12).
 *  Исполнитель он же постановщик — правило не нужно. */
export function executorOnlyOf(r: ControlRow): boolean {
  if (r.kind === 'deal' || !r.executor_bitrix_id || r.executor_bitrix_id === r.creator_bitrix_id) return false;
  return r.kind === 'rop' || isControlled(r);
}

/** Кто смотрит (для canChangeStatus): Bitrix ID и право «ставить задачи». */
export interface TaskViewer { bitrixId: string | null; userId: string; canManage: boolean; isSuperadmin?: boolean }

/** Поля строки tasker_tasks для правил приёмки (TaskRow их содержит). */
export interface ReviewRow extends ControlRow {
  creator_user_id: string | null; rop_bitrix_id: string | null; director_bitrix_id: string | null;
  bitrix_status: number | null; verdict: string | null; bitrix_responsible_id?: string | null;
}

/** Принять / вернуть задачу с контролем: суперадмин, постановщик, РОП или директор с правом «ставить задачи».
 *  Не сам менеджер и не исполнитель — иначе контроль постановщика теряет смысл (жалоба 02.12, собрание 03.12).
 *  Исключение — исполнитель, он же постановщик (Битрикс сам закрывает такую задачу без контроля). */
export function canReviewOf(r: ReviewRow, v: TaskViewer): boolean {
  if (!isControlled(r)) return false;
  if (v.bitrixId && v.bitrixId === r.manager_bitrix_id) return false;
  if (v.bitrixId && v.bitrixId === r.executor_bitrix_id && v.bitrixId !== r.creator_bitrix_id) return false;
  if (v.isSuperadmin) return true;
  if (!v.canManage) return false;
  if (r.creator_user_id === v.userId) return true;
  // «Практику» (разбор РОПа с менеджером) принимает директор или постановщик, не РОП (собрание 07.12, Осипов: «это
  // принимать должен директор — либо я, либо Попов»). У остальных задач — и РОП менеджера.
  if (r.kind === 'practice' || r.kind == null) return !!v.bitrixId && (r.creator_bitrix_id === v.bitrixId || r.director_bitrix_id === v.bitrixId);
  return !!v.bitrixId && (r.creator_bitrix_id === v.bitrixId || r.rop_bitrix_id === v.bitrixId || r.director_bitrix_id === v.bitrixId);
}

/** «Практика» висит на менеджере (в Битриксе или в Монолитике), а должна быть на РОПе (07.12). Только открытая и с РОПом. */
export function practiceOnManager(r: ReviewRow): boolean {
  if ((r.kind ?? 'practice') !== 'practice' || !r.rop_bitrix_id || r.rop_bitrix_id === r.manager_bitrix_id) return false;
  if ([5, 7].includes(Number(r.bitrix_status ?? 0)) || r.verdict) return false;
  return (r.bitrix_responsible_id ?? r.executor_bitrix_id) === r.manager_bitrix_id;
}

/** Вернуть практику РОПу: постановщик, директор, сам РОП (с правом ставить задачи) или суперадмин — не менеджер. */
export function canRestoreRopOf(r: ReviewRow, v: TaskViewer): boolean {
  if (!practiceOnManager(r)) return false;
  if (v.bitrixId && v.bitrixId === r.manager_bitrix_id) return false;
  if (v.isSuperadmin) return true;
  if (!v.canManage) return false;
  if (r.creator_user_id === v.userId) return true;
  return !!v.bitrixId && (r.creator_bitrix_id === v.bitrixId || r.rop_bitrix_id === v.bitrixId || r.director_bitrix_id === v.bitrixId);
}


/** Статус «Задачи РОПу» (331) по статусу Битрикса: замера нет — закрыта и принята = «Завершена» (без «На замере»),
 *  сдана = «Ждёт контроля» (TASK_CONTROL=Y, принимает постановщик). */
export function ropTaskStatus(bitrixStatus: number | null): TaskerStatus {
  const s = bitrixStatus ?? 2;
  return s === 5 || s === 7 ? 'done' : s === 4 ? 'review' : s === 3 ? 'in_progress' : 'new';
}

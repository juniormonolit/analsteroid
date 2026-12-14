// Правила отбора «дел и задач без сделок» (14.12, отзыв владельца: РОПа «хоронят» открытые записи звонков).
// Чистые функции без серверных импортов — одни и те же на сервере (plan.ts) и в предпросмотре мастера (planMath.ts).
//  • запись звонка (VOXIMPLANT_CALL) без срока и старше CALL_FRESH_DAYS — закрыть, РОПу не передавать;
//  • звонок моложе — РОПу строкой «перезвонить»; со сроком (запланированный) — как обычное дело;
//  • задача без сделки старше staleTaskDays — «старая»: по умолчанию передаётся РОПу, закрыть можно только осознанно
//    (staleTaskAction или исключением строки). Задачи УПД — никогда не закрываются (plan.ts).
// Дата создания неизвестна (старый черновик) — ничего не считаем устаревшим: не закрываем вслепую.
import { CALL_FRESH_DAYS, DEFAULT_STALE_TASK_DAYS, type DismissalAction, type DismissalItemInfo, type DismissalKind, type DismissalPlan } from './types';

const DAY = 86_400_000;

export function ageDays(info: DismissalItemInfo, now: number): number | null {
  if (!info.created) return null;
  const t = new Date(info.created).getTime();
  return Number.isNaN(t) ? null : Math.max(0, (now - t) / DAY);
}

export type CallClass = 'stale' | 'fresh' | null;
/** Класс записи звонка: stale — закрыть; fresh — «перезвонить»; null — не запись звонка / со сроком / возраст неизвестен. */
export function callClass(info: DismissalItemInfo, now: number): CallClass {
  if (!info.callRecord || info.deadline) return null;
  const age = ageDays(info, now);
  if (age == null) return null;
  return age > CALL_FRESH_DAYS ? 'stale' : 'fresh';
}

export const staleDays = (plan: DismissalPlan) => Math.max(0, Math.floor(plan.staleTaskDays ?? DEFAULT_STALE_TASK_DAYS));
export function isStaleTask(info: DismissalItemInfo, plan: DismissalPlan, now: number): boolean {
  const d = staleDays(plan);
  if (!d || info.upd) return false;
  const age = ageDays(info, now);
  return age != null && age > d;
}

/**
 * Автодействие строки — только когда действие вида «Передать» (умолчание) и нет исключения строки.
 * Возвращает null — действовать по общему правилу.
 */
export function autoAction(kind: DismissalKind, info: DismissalItemInfo, plan: DismissalPlan, now: number): { action: DismissalAction; note: string } | null {
  if (kind === 'activity_other') {
    const c = callClass(info, now);
    if (c === 'stale') return { action: 'close', note: 'запись звонка без срока — закрыта' };
    if (c === 'fresh') return { action: 'transfer', note: 'свежий звонок — перезвонить' };
  }
  if (kind === 'task_other' && isStaleTask(info, plan, now)) {
    return plan.staleTaskAction === 'close' ? { action: 'close', note: 'старая задача — завершена' } : { action: 'transfer', note: 'старая задача — на РОПа' };
  }
  return null;
}

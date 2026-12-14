// Типы и чистые функции «Ничьих задач» — общие для сервера (orphans.ts) и окна (ui/OrphansView.tsx).

// Правило — по данным прода 14.12 (repeat-orphan-tasks.sql): оргструктура уволенных не снимает (по ней из 711 открытых
// задач ничьих 0), поэтому «не работает» — по сотрудникам, Увольнятору и живому Битриксу; оргструктура — только отдел.
export type OrphanReason = 'bitrix_off' | 'dismissed' | 'emp_off' | 'no_employee' | 'leaving';
export const ORPHAN_REASON_LABEL: Record<OrphanReason, string> = {
  bitrix_off: 'отключён в Битриксе',
  dismissed: 'уволен в Увольняторе',
  emp_off: 'неактивен в сотрудниках',
  no_employee: 'учётка без сотрудника',
  leaving: 'уходит / объявлен',
};
/** «Уходит» — не уволен: решает РОП (в списке отдельной пометкой, получателем не предлагается). */
export const isGone = (r: OrphanReason | null) => r !== null && r !== 'leaving';

/** Признаки человека. emp: sa.employees.is_active (null — его там нет); bitrixActive: undefined — Битрикс недоступен. */
export interface PersonSignals {
  emp: boolean | null;
  runDone: boolean;
  /** Прогон Увольнятора черновик/отменён/идёт или объявлено об увольнении — но не уволен. */
  leaving: boolean;
  bitrixActive: boolean | undefined;
}

/** Причина или null — работает. Порядок — от самой твёрдой. */
export function orphanReason(x: PersonSignals): OrphanReason | null {
  if (x.bitrixActive === false) return 'bitrix_off';
  if (x.runDone) return 'dismissed';
  if (x.emp === false) return 'emp_off';
  if (x.emp === null) return 'no_employee';
  if (x.leaving) return 'leaving';
  return null;
}

export interface OrphanTask {
  taskId: number;
  title: string;
  status: number;
  deadlineAt: string | null;
  createdAt: string | null;
  dealId: number | null;
  dealTitle: string | null;
  /** Сделка всё ещё на том же неработающем — при передаче сменится и менеджер сделки. */
  dealOnOwner: boolean;
  clientKey: string | null;
  clientName: string | null;
  ownerId: string;
}
/** Статус 4 — сдана, ждёт приёмки постановщиком: в списке с пометкой, передать можно. */
export const AWAITING_CHECK = 4;

export interface OrphanOwner {
  id: string;
  name: string;
  department: string | null;
  reason: OrphanReason;
  tasks: number;
}

export interface OrphanList {
  owners: OrphanOwner[];
  tasks: OrphanTask[];
  recipients: { id: string; name: string }[];
}

/** «Поровну на выбранных»: каждому — равная доля; остаток (и порядок раздачи) — сначала менее загруженным (load —
 *  задач в работе сейчас). 4 задачи на двоих — по 2, 5 на двоих — 3 тому, у кого меньше. */
export function spreadEvenly(taskIds: number[], to: string[], load: Record<string, number> = {}): { taskId: number; to: string }[] {
  if (!to.length) return [];
  const order = [...to].sort((a, b) => (load[a] ?? 0) - (load[b] ?? 0));
  return taskIds.map((taskId, i) => ({ taskId, to: order[i % order.length] }));
}

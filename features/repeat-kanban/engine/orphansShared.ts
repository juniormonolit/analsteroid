// Типы и чистые функции «Ничьих задач» — общие для сервера (orphans.ts) и окна (ui/OrphansView.tsx).

export type OrphanReason = 'bitrix_off' | 'org_off' | 'not_in_org';
export const ORPHAN_REASON_LABEL: Record<OrphanReason, string> = {
  bitrix_off: 'уволен в Битриксе',
  org_off: 'неактивен в оргструктуре',
  not_in_org: 'учётка без сотрудника',
};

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

/** Причина «не работает» или null — работает. bitrixActive: undefined — Битрикс недоступен (судим по БД). */
export function orphanReason(x: { orgActive: boolean | null; empActive: boolean | null; bitrixActive: boolean | undefined }): OrphanReason | null {
  if (x.bitrixActive === false) return 'bitrix_off';
  if (x.orgActive === false) return 'org_off';
  if (x.orgActive === null && x.empActive !== true) return 'not_in_org';
  return null;
}

/** «Поровну на выбранных»: каждому — равная доля; остаток (и порядок раздачи) — сначала менее загруженным (load —
 *  задач в работе сейчас). 4 задачи на двоих — по 2, 5 на двоих — 3 тому, у кого меньше. */
export function spreadEvenly(taskIds: number[], to: string[], load: Record<string, number> = {}): { taskId: number; to: string }[] {
  if (!to.length) return [];
  const order = [...to].sort((a, b) => (load[a] ?? 0) - (load[b] ?? 0));
  return taskIds.map((taskId, i) => ({ taskId, to: order[i % order.length] }));
}

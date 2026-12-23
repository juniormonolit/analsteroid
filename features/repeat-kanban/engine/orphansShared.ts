// Типы и чистые функции «Ничьих задач» — общие для сервера (orphans.ts) и окна (ui/OrphansView.tsx).

// Правило — по данным прода 14.12 (repeat-orphan-tasks.sql): оргструктура уволенных не снимает (по ней из 711 открытых
// задач ничьих 0), поэтому «не работает» — по сотрудникам, Увольнятору и живому Битриксу; оргструктура — только отдел.
// Отсутствие в sa.employees — НЕ признак (v2 14.12: 11 живых менеджеров МСК, 93 задачи — новых сотрудников там просто нет).
// Отзыв РОПа 14.12 (Генкал 1910, Бабак 1850): sa.employees.is_active=false у работающих — устаревший флаг, а в Битриксе
// они активны. Поэтому sa.employees — НЕ признак вовсе (ни «нет», ни «неактивен»). Решают только живой Битрикс и Увольнятор.
export type OrphanReason = 'bitrix_off' | 'dismissed' | 'leaving';
export const ORPHAN_REASON_LABEL: Record<OrphanReason, string> = {
  bitrix_off: 'отключён в Битриксе',
  dismissed: 'уволен в Увольняторе',
  leaving: 'уходит / объявлен',
};
/** «Уходит» — не уволен: решает РОП (в списке отдельной пометкой, на доску «Ничьих» сам не попадает, получателем не предлагается). */
export const isGone = (r: OrphanReason | null | undefined): r is 'bitrix_off' | 'dismissed' => r === 'bitrix_off' || r === 'dismissed';

/** Признаки человека. bitrixActive: undefined — Битрикс недоступен. */
export interface PersonSignals {
  runDone: boolean;
  /** Прогон Увольнятора черновик/отменён/идёт или объявлено об увольнении — но не уволен. */
  leaving: boolean;
  bitrixActive: boolean | undefined;
}

/** Причина или null — работает. Порядок — от самой твёрдой. */
export function orphanReason(x: PersonSignals): OrphanReason | null {
  if (x.bitrixActive === false) return 'bitrix_off';
  if (x.runDone) return 'dismissed';
  if (x.leaving) return 'leaving';
  return null;
}

/** Аккаунты переиспользуют: уволенному слоту потом дают нового человека. Имя, появившееся после прогона Увольнятора и
 *  похожее на человеческое (не «manager116», не «User 17717»), — на аккаунте снова работают, прогон о прежнем. */
export function isHumanName(name: string | null | undefined): boolean {
  const n = (name ?? '').trim();
  return /[а-яё]{2,}\s+[а-яё]{2,}/i.test(n) && !/^(user|manager|logist)\s*\d+$/i.test(n);
}
export const reoccupied = (finishedAt: Date | string | null, names: { name: string; from: Date | string }[]): boolean =>
  !!finishedAt && names.some(x => isHumanName(x.name) && new Date(x.from).getTime() > new Date(finishedAt).getTime());

/** Доска «Ничьих» (жалоба РОПа 23.12: «перекинули на других менеджеров, а они всё ещё висят»): карточке здесь место,
 *  пока её открытая задача — на неработающем, а без открытой задачи — пока неработающий ведёт заказчика. */
export function isOrphanCard(
  c: { managerId: string; currentManagerId: string | null; openTaskOwnerId: string | null }, gone: (id: string) => boolean,
): boolean {
  return gone(c.openTaskOwnerId ?? c.currentManagerId ?? c.managerId);
}

/** Аккаунт для пикера менеджеров доски: off — почему не работает (нет — работает). */
export interface ZoneAccount { id: string; name: string; off?: OrphanReason }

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
  /** false — Битрикс не ответил, список по копии задач (может показать уже закрытые/переданные). */
  verified: boolean;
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

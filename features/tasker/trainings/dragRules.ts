// Перенос занятия перетаскиванием в недельной сетке (отзыв тренера 17.12: «зажать мышкой и переместить» вместо
// «Изменить → время → Сохранить»). Чистые правила без DOM и сети — проверяет scripts/assert-tasker-training-drag.ts.
// Сам перенос — тот же PATCH /api/tasker/trainings/:id, что у «Изменить» (задачи участников, напоминалка, календарь).

/** Сдвиг указателя, после которого нажатие — перетаскивание, а не клик (клик по карточке открывает детали). */
export const DRAG_THRESHOLD_PX = 5;

export const movedEnough = (dx: number, dy: number, threshold = DRAG_THRESHOLD_PX) => dx * dx + dy * dy >= threshold * threshold;

export interface DragEventLike {
  id: number;
  title: string;
  startsAt: string;
  durationMin: number;
  canEdit: boolean;
  cancelledAt: string | null;
  heldAt?: string | null;
  mergedInto?: number | null;
}

/** Тащить можно то же, что «Изменить» (event.canEdit с сервера), и только будущее, не проведённое, не отменённое. */
export function canDragEvent(e: DragEventLike, nowMs: number): boolean {
  return e.canEdit && !e.cancelledAt && !e.heldAt && !e.mergedInto && Date.parse(e.startsAt) > nowMs;
}

export type DropVerdict =
  | { ok: true; startsAt: string; durationMin: number }
  | { ok: false; reason: string; same?: boolean };

/**
 * Можно ли бросить занятие в ячейку day|time. Время — только по сетке слотов (как в «Изменить», ce6eca81):
 * нет слота — нельзя; длительность — длительность слота. Слот прошёл, закрыт тренером или в нём уже другое
 * занятие — нельзя, с причиной (подсветка красным). Та же ячейка — не перенос.
 */
export function dropVerdict(input: {
  event: DragEventLike;
  day: string;
  time: string;
  slot: { durationMin: number } | null;
  /** Занятия, уже стоящие в этой ячейке. */
  occupants: { id: number; title: string }[];
  /** Есть ли закрытие записи тренером на это время. */
  closed: string | null;
  nowMs: number;
}): DropVerdict {
  const { event, day, time, slot, occupants, closed, nowMs } = input;
  const startMs = Date.parse(`${day}T${time}:00+03:00`);
  if (!slot) return { ok: false, reason: 'Здесь нет слота сетки' };
  if (Date.parse(event.startsAt) === startMs) return { ok: false, reason: 'Занятие уже здесь', same: true };
  if (startMs <= nowMs) return { ok: false, reason: 'Это время уже прошло' };
  const other = occupants.find(o => o.id !== event.id);
  if (other) return { ok: false, reason: `Слот занят: «${other.title}»` };
  if (closed !== null) return { ok: false, reason: closed ? `Время закрыто: ${closed}` : 'Время закрыто тренером' };
  return { ok: true, startsAt: new Date(startMs).toISOString(), durationMin: slot.durationMin };
}

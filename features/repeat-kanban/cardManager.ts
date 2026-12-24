// Кто сейчас менеджер заказчика. managerId карточки — ПРОДАВЕЦ (за ним числится заказчик), задачу и сделку может вести
// другой: сменили менеджера при постановке. 24.12, Будковский: в «На доработку» стояло «Алина Крайнова (без смены)»
// у задачи Светланы Луневой. Всё, что уходит менеджеру или называет его, берёт человека отсюда, а не managerId.
import type { KanbanCard } from './engine/board';

export interface Person { id: string; name: string }
type Src = Pick<KanbanCard, 'managerId' | 'managerName' | 'currentManager'> & { task: { responsibleId: string | null; responsibleName: string | null } | null };

/** Ответственный за сделку: на него ставится новая задача без смены менеджера. */
export const dealManager = (c: Omit<Src, 'task'>): Person => c.currentManager ?? { id: c.managerId, name: c.managerName };

/** Исполнитель задачи карточки: ему она вернётся «без смены». Нет задачи — ответственный за сделку. */
export function taskManager(c: Src): Person {
  const id = c.task?.responsibleId;
  if (!id) return dealManager(c);
  const own = dealManager(c);
  return { id, name: c.task!.responsibleName ?? (id === own.id ? own.name : id === c.managerId ? c.managerName : 'текущий менеджер') };
}

/** «Сменить менеджера» у возвращаемой задачи — только если выбран НЕ её исполнитель. executor null — задачу удалили. */
export const isReassign = (chosen: unknown, executor: string | null): chosen is string =>
  typeof chosen === 'string' && /^\d{1,10}$/.test(chosen) && chosen !== executor;

// Журнал переходов задач запросов логистам (v2, миграция 312). Контракт модуля событий.
// Только ID, статусы, люди и время — названия/описания задач сюда не попадают (адреса и телефоны клиентов).

/** Статусы задачи Битрикса: 1 новая, 2 ждёт выполнения, 3 выполняется, 4 ждёт контроля, 5 завершена, 6 отложена, 7 отклонена. */
export type TaskStatus = 1 | 2 | 3 | 4 | 5 | 6 | 7;
/** «Открыта, а какая именно — неизвестно»: в событии был только мета-статус (−1 просрочена, −2 не просмотрена, −3 почти просрочена). */
export const OPEN_UNKNOWN = 0;

export const DONE_STATUSES: ReadonlySet<number> = new Set([4, 5]);
export const OPEN_STATUSES: ReadonlySet<number> = new Set([1, 2, 3, 6]);
/** Закрыта насовсем — опрос и чат не нужны. */
export const CLOSED_STATUSES: ReadonlySet<number> = new Set([5, 7]);

export type JournalSource = 'webhook' | 'payload_raw' | 'poll' | 'action';

/** Наблюдение состояния задачи (из tasks.task.get / tasks.task.list / строки payload_raw). */
export interface TaskSnapshot {
  taskId: number;
  groupId: number | null;
  /** реальный статус 1..7; OPEN_UNKNOWN — только мета-статус; null — неизвестен */
  status: number | null;
  responsibleId: number | null;
  createdBy: number | null;
  createdAt: string | null;
  changedBy: number | null;
  changedAt: string | null;
  statusChangedBy: number | null;
  statusChangedAt: string | null;
  closedAt: string | null;
  chatId: number | null;
}

/** Строка журнала (как в logist_task_events). */
export interface JournalRow {
  taskId: number;
  groupId: number | null;
  at: string;
  statusFrom: number | null;
  statusTo: number | null;
  responsibleFrom: number | null;
  responsibleTo: number | null;
  changedBy: number | null;
  source: JournalSource;
  sourceRef?: number | null;
  event?: string | null;
}

/** Последнее известное по журналу состояние задачи (для «было» при вебхуке, где Битрикс даёт только ID). */
export interface KnownState {
  status: number | null;
  responsibleId: number | null;
  at: string | null;
}

/** Цикл запроса — методика Пульта снабжения (lib/supplyPanel/calc.ts buildTask). Часы — рабочие. */
export interface TaskCycle {
  n: number;
  start: string;
  /** первое «выполняется» (3) в цикле */
  take: string | null;
  /** ответ = переход в 4/5 */
  answer: string | null;
  /** принято = 5 */
  accept: string | null;
  /** возобновление (4/5 → открыта) — начало следующего цикла */
  reopen: string | null;
  reopenBy: number | null;
  /** исполнитель на момент ответа */
  answeredBy: number | null;
  skipTake: boolean | null;
  takeH: number | null;
  execH: number | null;
  answerH: number | null;
  cycleH: number | null;
}

export type SlaState = 'none' | 'ok' | 'hot' | 'overdue';

export interface SlaInfo {
  state: SlaState;
  hours: number;
  /** старт текущего (открытого) цикла */
  cycleStart: string | null;
  deadline: string | null;
  /** остаток рабочих часов; отрицательный — просрочка */
  leftHours: number | null;
}

export type ChatAuthorRole = 'manager' | 'logist' | 'other';

/** Итог чтения чата задачи — без текстов. */
export interface ChatSummary {
  lastMessageAt: string | null;
  lastAuthorId: number | null;
  lastAuthorRole: ChatAuthorRole | null;
  lastManagerAt: string | null;
  lastLogistAt: string | null;
  managerAnswered: boolean;
  logistAnswered: boolean;
}

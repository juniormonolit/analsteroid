// «Мои задачи» (/my, MY_TASKS_SPEC.md) — общие типы движка и API.

/** Статусы Битрикса: 1 новая, 2 ждёт выполнения, 3 выполняется, 4 ждёт контроля, 5 завершена, 6 отложена, 7 отклонена. */
export const BX_STATUS = { NEW: 1, PENDING: 2, IN_PROGRESS: 3, WAITING_CONTROL: 4, DONE: 5, DEFERRED: 6, DECLINED: 7 } as const;

export type MyRole = 'responsible' | 'accomplice' | 'creator' | 'auditor';

export interface MyTask {
  id: number;
  title: string;
  status: number;
  groupId: number | null;
  groupName: string | null;
  responsibleId: string | null;
  responsibleName: string | null;
  creatorId: string | null;
  creatorName: string | null;
  accomplices: string[];
  auditors: string[];
  deadline: string | null;
  createdAt: string | null;
  changedAt: string | null;
  closedAt: string | null;
  /** 0 низкий, 1 обычный, 2 высокий. */
  priority: number;
  dealId: number | null;
  /** Сумма сделки (sa.deals.amount) — для ранжирования; null — сделки нет или не нашлась. */
  dealAmount: number | null;
  deadlineMoves: number;
  deadlineMovesByExecutor: number;
}

export type FocusSectionKey = 'burning' | 'today' | 'waiting' | 'delegated' | 'helping' | 'later' | 'backlog';

export interface FocusItem {
  task: MyTask;
  /** Роль смотрящего в задаче (главная: исполнитель > соисполнитель > постановщик > наблюдатель). */
  role: MyRole;
  /** Почему задача в секции — короткая подпись на карточке. */
  reason: string;
  /** Просрочка в днях (целых, ≥ 1 — если срок прошёл); 0 — не просрочена. */
  overdueDays: number;
  /** Текст главной кнопки. В MVP-1 она открывает окно задачи; действия от имени сотрудника — MVP-2. */
  action: 'Принять' | 'Сделал' | 'Принять работу' | 'Ответить' | 'Открыть';
}

export interface FocusSection {
  key: FocusSectionKey;
  title: string;
  items: FocusItem[];
  /** Сколько показывать сразу; остальное — «ещё N» (у «Сегодня» — 7). null — все. */
  visible: number | null;
  /** Свёрнута по умолчанию («Позже», «Завалы»). */
  collapsed: boolean;
}

export interface FocusPerson { id: string; name: string; deptName: string | null }

export interface SyncInfo {
  /** 'own' — своя синхронизация (my_tasks_bx), 'copy' — откат на копию Roan (до миграции 336 / синк ещё не заливал). */
  source: 'own' | 'copy';
  /** Когда синк последний раз успешно прошёл (ISO); null — неизвестно. */
  syncedAt: string | null;
  /** Данные старше 15 минут — плашка «могут отставать». */
  stale: boolean;
}

export interface FocusResponse {
  person: FocusPerson;
  /** Смотрит не сам человек, а руководитель — только чтение. */
  readOnly: boolean;
  sections: FocusSection[];
  counts: { burning: number; today: number; waiting: number; delegated: number; helping: number; later: number; backlog: number };
  sync: SyncInfo;
  notes: string[];
}

export interface AllFilters {
  q?: string;
  roles?: MyRole[];
  /** open | waiting | closed | all */
  state?: 'open' | 'waiting' | 'closed' | 'all';
  groupIds?: number[];
  overdueOnly?: boolean;
}

export interface AllRow { task: MyTask; roles: MyRole[]; overdueDays: number }

export interface AllResponse {
  person: FocusPerson;
  readOnly: boolean;
  rows: AllRow[];
  /** Обрезано по лимиту строк. */
  truncated: boolean;
  groups: { id: number; name: string }[];
  sync: SyncInfo;
}

export type Light = 'red' | 'yellow' | 'green';

export interface DeptRow {
  id: string;
  name: string;
  deptName: string | null;
  open: number;
  /** Просрочено ≤ 30 дней (горит). */
  burning: number;
  /** Просрочено > 30 дней (завалы, амнистия — без эскалации). */
  backlog: number;
  /** Самая старая «горящая» просрочка, дней. */
  oldestBurningDays: number;
  /** Сдал на контроль и ждёт постановщика (как исполнитель). */
  waitingControl: number;
  /** Ему на приёмку (он постановщик, задача ждёт контроля). */
  toAccept: number;
  /** Переносов срока исполнителем за 30 дней. */
  movesByExecutor30d: number;
  light: Light;
  /** Задач на сегодня (я исполнитель: срок сегодня + горящие) — мини-полоса загрузки «Команды» (по 30 мин на задачу). */
  todayTasks: number;
  /** Закрыто исполнителем с понедельника. */
  closedWeek: number;
}

export interface DeptResponse { rows: DeptRow[]; sync: SyncInfo; notes: string[] }

export interface MyTaskCardView {
  id: number;
  title: string;
  status: number;
  groupName: string | null;
  responsibleName: string | null;
  creatorName: string | null;
  accompliceNames: string[];
  auditorNames: string[];
  deadline: string | null;
  createdAt: string | null;
  closedAt: string | null;
  dealId: number | null;
  url: string;
  dealUrl: string | null;
  descriptionBb: string | null;
  checklist: { title: string; done: boolean }[] | null;
  chat: import('@/features/big-deals-kanban/engine/taskDetails').BigChatMessage[] | null;
  deadlineLog: { oldDeadline: string | null; newDeadline: string | null; at: string; byExecutor: boolean }[];
  deadlineMoves: number;
  deadlineMovesByExecutor: number;
  me: string | null;
  bitrixError: string | null;
}

// ── «Мои задачи» 2.0, итерация 1: доска и день ──────────────────────────────────────────────────────────────────────
export interface BoardResponse {
  person: FocusPerson;
  readOnly: boolean;
  items: import('./board').BoardItem[];
  tiles: import('./board').DoneTiles;
  truncated: boolean;
  sync: SyncInfo;
  notes: string[];
}

export interface DayResponse {
  /** Понедельник недели (YYYY-MM-DD, МСК). */
  weekStart: string;
  busy: { start: string; end: string; title: string; source: string; allDay?: boolean; url?: string | null }[];
  /** Календарь Битрикса ответил (иначе — только события Монолитики). */
  bitrixChecked: boolean;
}

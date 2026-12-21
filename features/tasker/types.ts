// Задачник — контракт API между сессиями A (ядро), B (виды), C (форма), D (обучения).
// Источник правды по смыслу — ai_docs/fresh_docs/TASKER_SPEC.md.
// Файл без серверных импортов: безопасно тянуть и в клиентские компоненты.

// ── Справочники ─────────────────────────────────────────────────────────────

/** Группа темы — для группировки/фильтра на доске. */
export type TaskerMetricGroup = 'conversion' | 'check' | 'activity' | 'repeat' | 'product' | 'deal' | 'rop';

export const TASKER_METRIC_GROUP_LABELS: Record<TaskerMetricGroup, string> = {
  conversion: 'Конверсии',
  check: 'Чеки',
  activity: 'Активность',
  repeat: 'Повторка',
  product: 'Товарные группы',
  deal: 'Сделки',
  rop: 'Задачи РОПу',
};

/** Метрика из белого списка «прокачиваемых» (таблица tasker_metrics). */
export interface TaskerMetric {
  /** id метрики в движке отчётов (features/reports/engine/metrics). */
  id: string;
  label: string;
  group: TaskerMetricGroup;
  /** true — «больше = лучше», false — «меньше = лучше». */
  higherIsBetter: boolean;
  /** Формат значения для отображения. */
  format: 'percent' | 'money' | 'number';
  /** Тег задачи в Битриксе (тема). */
  tag: string;
  sortOrder: number;
  /** Тип темы (миграция 282): показатель каталога или «материалы по товарной группе». Нет — 'metric'. */
  kind?: TaskerTopicKind;
  /** sa.product_groups.id (шкала kc) — только kind = product_group. */
  productGroupId?: string | null;
  /** Что замеряем у товарной группы: сумму продаж или долю в продажах менеджера. */
  pgMeasure?: TaskerPgMeasure | null;
  /** false — тема в архиве: в форме не предлагается, старые задачи с ней живут. Нет — активна. */
  active?: boolean;
  /** План разбора для РОПа (миграция 302, собрание 26.11 п.6) — уходит в описание задачи «Практика». */
  practicePlan?: string | null;
}

/** Тема задачи (миграция 282): «metric» — показатель каталога отчётов, «product_group» — товарная группа.
 *  «deal» (миграция 289) — служебная тема задач по сделке (id 'deal'): только шаблоны текста, без замера,
 *  в формах показателей не предлагается. «rop» (миграция 331) — то же для «Задачи РОПу» (id 'rop'). */
export type TaskerTopicKind = 'metric' | 'product_group' | 'deal' | 'rop';
/** Служебная тема (только шаблоны текста, без замера): 'deal' и 'rop'. */
export const isServiceTopicKind = (k: TaskerTopicKind | null | undefined) => k === 'deal' || k === 'rop';
/** id служебной темы «Задачи РОПу» (tasker_metrics, миграция 331). */
export const TASKER_ROP_TOPIC_ID = 'rop';

/** id служебной темы задач по сделке (tasker_metrics, миграция 289). */
export const TASKER_DEAL_TOPIC_ID = 'deal';
/** Шаблоны «Задачи по товару» (миграция 334): служебная тема kind 'rop', свой раздел в «Шаблонах». */
export const TASKER_PRODUCT_TASK_TOPIC_ID = 'product_task';
export type TaskerPgMeasure = 'amount' | 'share';

/** Шаблон рекомендаций по метрике (tasker_templates). */
export interface TaskerTemplate {
  id: number;
  metricId: string;
  title: string;
  body: string;
  sortOrder: number;
}

// ── Снимок ──────────────────────────────────────────────────────────────────

export interface TaskerPeriod {
  /** YYYY-MM-DD включительно */
  from: string;
  /** YYYY-MM-DD включительно */
  to: string;
}

/** Снимок цифр по одному менеджеру на момент постановки (и он же — формат замера). */
export interface Snapshot {
  /** Значение менеджера за период (null — нет данных / знаменатель 0). */
  value: number | null;
  /** Среднее по отделу за тот же период = строка «Итого» отдела (взвешенное). */
  deptAvg: number | null;
  /** Собственное среднее менеджера за 6 полных месяцев до периода. */
  ownAvg6m: number | null;
  deptName: string | null;
  /** Знаменатель метрики ≥ 5 (иначе вердикт «мало данных»; ставить задачу можно). */
  enoughData: boolean;
  /** Знаменатель (для пояснения «мало данных»), если метрика — отношение. */
  denominator?: number | null;
}

// ── Задачи ──────────────────────────────────────────────────────────────────

/**
 * Статус для доски. Первые три — из Битрикса (живой tasks.task.list):
 * new (1/2), in_progress (3), done (5; 6/7 — тоже done). «Ждёт контроля» убран (правка 23.11, задачи —
 * TASK_CONTROL='N'); статус 4 у старых задач читается как завершённая.
 * review — задача с контролем постановщика (по сделке с 02.12; «Практика» с 03.12 — task_control): исполнитель завершил
 * (4 «ждёт контроля»), постановщик/РОП/директор принимает или возвращает с комментарием (собрания 02.12 и 03.12).
 * measuring — Битрикс-задача завершена, ждёт контрольной даты замера.
 * result — вердикт поставлен.
 */
/** Вкладка Задачника по тому, на ком задача (собрание 17.12): менеджеры / РОПы и директора / логистика. */
export type TaskerGroup = 'managers' | 'rops' | 'logistics';

export type TaskerStatus =
  | 'new'
  | 'in_progress'
  | 'review'
  | 'done'
  | 'measuring'
  | 'result';

export const TASKER_STATUS_LABELS: Record<TaskerStatus, string> = {
  new: 'Новая',
  in_progress: 'В работе',
  review: 'Ждёт контроля',
  done: 'Завершена',
  measuring: 'На замере',
  result: 'Итог',
};

/** Статусы, которые можно выставить из Монолитики (перетаскивание = смена в Битриксе).
 *  'done' — только с doneNote («Что сделано»); из «Завершена»/«На замере» без вердикта можно вернуть назад. */
export type TaskerPatchableStatus = 'new' | 'in_progress' | 'done';

/** Тип задачи (правка 23.11): теория — исполнитель тренер (tasker_settings.trainer), практика — РОП/постановщик.
 *  deal (миграция 289) — задача по конкретной сделке из дриллдауна: исполнитель — менеджер сделки.
 *  rop (миграция 331, 17.12) — «Задача РОПу»: исполнитель РОП, менеджеров нет, без замера; принимает постановщик. */
export type TaskerTaskKind = 'theory' | 'practice' | 'deal' | 'rop';
/** У задачи есть замер показателя и вердикт (практика / теория). У 'deal' — автопроверка сделки, у 'rop' — ничего. */
export const isMeasuredKind = (k: TaskerTaskKind | null | undefined) => k == null || k === 'practice' || k === 'theory';

export const TASKER_KIND_LABELS: Record<TaskerTaskKind, string> = {
  theory: 'Теория',
  practice: 'Практика',
  deal: 'Сделка',
  rop: 'Задача РОПу',
};

/** achieved…not_enough_data — замер метрики; deal_* — автопроверка задачи по сделке к сроку. */
export type TaskerVerdict = 'achieved' | 'improved' | 'no_change' | 'not_enough_data'
  | 'deal_won' | 'deal_lost' | 'deal_moved' | 'deal_stuck';

export const TASKER_VERDICT_LABELS: Record<TaskerVerdict, string> = {
  achieved: 'Достигнуто',
  improved: 'Рост, не дотянул',
  no_change: 'Без изменений',
  not_enough_data: 'Мало данных',
  deal_won: 'Сделка продана',
  deal_lost: 'Сделка проиграна',
  deal_moved: 'Сделка сдвинулась',
  deal_stuck: 'Без движения',
};

/** Снимок сделки (задачи kind = deal): при постановке — tasker_tasks.deal_snapshot, на проверке — measured_snapshot. */
export interface TaskerDealSnapshot {
  dealId: number;
  title: string | null;
  /** Клиент (компания / контакт) — из кэша имён Битрикса; null — не нашли. */
  client: string | null;
  amount: number | null;
  funnel: string | null;
  stageId: string | null;
  stage: string | null;
  /** sa.stages.event_type текущей стадии: created/called/reserved/confirmed/sold/shipped/lost. */
  stageType: string | null;
  /** С какого момента сделка в этой стадии (ISO): последний переход по deal_events; нет истории — дата изменения сделки. */
  stageSince: string | null;
  stageSinceSource: 'history' | 'updated' | null;
  daysInStage: number | null;
  soldAt: string | null;
  lostAt: string | null;
  managerId: number | null;
  managerName: string | null;
  /** Ссылка на сделку в Битриксе. */
  url: string;
  /** ISO — когда снят снимок. */
  at: string;
  /** Задача логистике (17.12): откуда поставлена — задача БЧ / повторки в Битриксе и её карточка в Монолитике (меню «Ссылки»). */
  source?: { board: 'big' | 'repeat'; taskId: number; bitrixUrl: string; appPath: string } | null;
}

/** Состояние синхронизации с Битриксом (outbox). */
export type TaskerSyncState = 'pending' | 'synced' | 'failed';

export interface TaskerPerson {
  /** id менеджера в оргструктуре (= Bitrix user id). */
  id: number;
  name: string;
}

export interface TaskerChecklistItem {
  clientKey: string;
  title: string;
  /** Ссылка на CRM-сущность заказчика (если есть). */
  crmUrl?: string | null;
  done?: boolean;
}

/** Значение менеджера за период «с постановки по сегодня» (прогретый кэш). */
export interface TaskerCurrent {
  value: number | null;
  enoughData: boolean;
  denominator: number | null;
  /** YYYY-MM-DD */
  from: string;
  to: string;
  /** ISO — когда посчитано. */
  at: string;
}

export interface TaskerTask {
  id: number;
  bitrixTaskId: number | null;
  /** https://…/company/personal/user/…/tasks/task/view/ID/ — если задача уже в Битриксе. */
  bitrixUrl: string | null;
  syncState: TaskerSyncState;
  syncError: string | null;

  title: string;
  body: string;
  /** Тип: теория (исполнитель — тренер) / практика (РОП/постановщик). Старые задачи (до 23.11) — 'practice'. */
  kind: TaskerTaskKind;
  /** Bitrix ID исполнителя (= RESPONSIBLE_ID; tasker_tasks.executor_bitrix_id). У старых задач — менеджер. */
  executorBitrixId: string | null;
  /** Исполнитель с именем (то же лицо, что executorBitrixId). */
  assignee: TaskerPerson | null;
  /** Менеджер — объект задачи (о встрече узнаёт из календаря), не исполнитель. */
  manager: TaskerPerson;
  rop: TaskerPerson | null;
  director: TaskerPerson | null;
  creator: TaskerPerson;
  departmentName: string | null;

  metricId: string;
  metricLabel: string;
  metricGroup: TaskerMetricGroup;
  higherIsBetter: boolean;
  format: TaskerMetric['format'];

  period: TaskerPeriod;
  snapshot: Snapshot;
  target: number | null;
  templateId: number | null;

  /** ISO datetime */
  deadline: string;
  durationMin: number;
  /** Плановый слот (START_DATE_PLAN), ISO datetime. */
  slotStart: string | null;
  slotEnd: string | null;
  /** YYYY-MM-DD — дата автозамера. */
  controlDate: string;

  status: TaskerStatus;
  /** Вкладка «на ком задача» (17.12; features/tasker/executorGroup.ts). Нет — «Менеджеры» (одиночная задача по ?ids=). */
  group?: TaskerGroup;
  /** Сырой статус Битрикса (1..7), если известен. */
  bitrixStatus: number | null;
  closedAt: string | null;

  /** «Что сделано» — обязательное резюме при завершении (уходит комментарием в задачу Битрикса). */
  doneNote: string | null;
  doneAt: string | null;
  doneBy: string | null;
  /** Ждёт контроля с (ISO): смена статуса на «ждёт контроля» в Битриксе, иначе сдача из Монолитики. Не в «review» — null. */
  reviewSince?: string | null;
  /** Закрыта (в т.ч. прямо в Битриксе) без отчёта «Что сделано» — красная пометка, отчёт можно дописать
   *  (собрание 30.11 п.2; возвращать ли такие в работу — решение владельца, пока только пометка). */
  noReport?: boolean;
  /** Текущий пользователь может дописать отчёт к noReport-задаче (исполнитель / постановщик / РОП / директор). */
  canReport?: boolean;
  /** «Сейчас» для карточки — из прогретого кэша (фоновая задача, warm.ts); нет — карточка считает сама
   *  (POST /api/tasker/snapshot с withOwnAvg:false). Период — с дня постановки по сегодня (МСК). */
  current?: TaskerCurrent | null;
  /** Может ли текущий пользователь менять статус/завершать (исполнитель или постановщик с правом). Менеджер — только чтение. */
  canChangeStatus: boolean;
  /** Задача по сделке: может принять / возобновить (постановщик, РОП, директор с правом ставить задачи; не сам менеджер). */
  canReview?: boolean;
  /** Задача с контролем постановщика (TASK_CONTROL='Y', миграция 316): исполнитель завершает → «Ждёт контроля» →
   *  постановщик/директор «Принять» или «Вернуть». С 03.12 — задачи по сделке и «Практика» (постановщик ≠ исполнитель). */
  taskControl?: boolean;
  /** «На доработку» (миграция 318): РОП вернул задачу, исполнитель ещё не сдал заново. null — не возвращали. */
  returnedAt?: string | null;
  returnedBy?: string | null;
  /** Что доделать — комментарий РОПа при возврате (null — вернули в Битриксе без комментария в Задачнике). */
  returnComment?: string | null;
  /** «Практика» висит на менеджере, а должна быть на РОПе (собрание 07.12 п.1): inBitrix — исполнителя сменили в самом
   *  Битриксе (иначе так поставили); canFix — текущий пользователь может нажать «Вернуть РОПа» (PATCH restoreRop). */
  practiceOnManager?: { inBitrix: boolean; canFix: boolean } | null;
  /** Текущий пользователь — исполнитель, который СДАЁТ задачу на проверку («Сдать на проверку»), а не закрывает её. */
  submitsForReview?: boolean;
  /** Задача «Укажите адрес объекта» (БЧ газобетон, 15.12): закрыть можно только с адресом; prefill — адрес из сделки
   *  при постановке (не самовывоз), подставить в поле. Нет поля — обычная задача. */
  objectAddress?: { prefill: string | null } | null;
  /** Срок при постановке (миграция 316); null — неизвестен (старые задачи до 03.12 без истории). */
  deadlineInitial?: string | null;
  /** Суммарный перенос срока от постановки, рабочих дней (пн–пт). Больше TASKER_POSTPONE_PLATE_WORKDAYS — плашка. */
  postponedWorkDays?: number | null;

  verdict: TaskerVerdict | null;
  /** Значение на замере (тот же формат, что snapshot.value). */
  measuredValue: number | null;
  /** Окно автозамера (с дня постановки по день перед контрольной датой, ≥ 7 дней) — подпись «с … по …» в окне задачи (14.12). */
  measurePeriod?: TaskerPeriod | null;
  measuredAt: string | null;

  sessionId: number | null;
  trainingEventId: number | null;
  /** Не был на занятии (317, «Проведено»): задача не закрыта и снова в очереди тренера. Только у открытых. */
  trainingMissedAt?: string | null;
  checklist: TaskerChecklistItem[];

  /** Задача по сделке (kind = deal): сделка и снимок при постановке; результат проверки — dealResult. */
  dealId?: number | null;
  deal?: TaskerDealSnapshot | null;
  dealResult?: TaskerDealSnapshot | null;

  createdAt: string;

  // ── Общий канбан (ТЗ 08.12 «единый канбан», этап 2) — заполняет GET /api/tasker/tasks (engine/board.ts) ──
  /** Задача «моя»: смотрящий — исполнитель или постановщик (быстрый фильтр «Мои»). */
  mine?: boolean;
  /** Что нового для СМОТРЯЩЕГО с его прошлого открытия задачи (миграция 323, tasker_task_seen); null — ничего. */
  fresh?: TaskerFresh | null;
  /** Заметка к карточке (миграция 323, tasker_task_notes): видна всем, кто видит задачу; в Битрикс не уходит. */
  note?: TaskerCardNote | null;
  /** Сделка задачи «сейчас» (sa.deals) — сумма, стадия, «дело на»; только у kind = deal. null — БД недоступна. */
  dealLive?: TaskerDealLive | null;
}

/** «Новое» на карточке: task — новая задача (поставил не смотрящий), control — сдана на проверку, returned — вернули
 *  на доработку. Порядок — по важности. Вид — как BigFresh у больших (общий FreshChip). */
export type TaskerFreshKind = 'control' | 'returned' | 'task';
export interface TaskerFresh { kinds: TaskerFreshKind[]; since: string }
export interface TaskerCardNote { text: string; author: string | null; at: string }
export interface TaskerDealLive {
  amount: number | null;
  stage: string | null;
  closed: 'won' | 'lost' | null;
  /** Ближайшее открытое дело (как «Дело на» больших и отчётов, lib/reports/nextActivity.ts). */
  nextActivity: { at: string | null; type: string | null; name: string | null } | null;
  contactId: number | null;
  companyId: number | null;
}

/** Плашка «срок перенесён»: суммарный перенос от постановки больше стольких рабочих дней (собрание 03.12 п.3). */
export const TASKER_POSTPONE_PLATE_WORKDAYS = 3;

/** Перенос срока задачи (tasker_deadline_changes, миграция 316) — история в карточке (собрание 03.12 п.3). */
export interface TaskerDeadlineChange {
  id: number;
  from: string | null;
  to: string;
  byBitrixId: number | null;
  byName: string | null;
  /** monolitika — из карточки Задачника; review — «Вернуть» с новым сроком; bitrix — прямо в Битриксе. */
  source: 'monolitika' | 'review' | 'bitrix';
  at: string;
  /** На сколько рабочих дней сдвинули (минус — раньше). */
  workDays: number | null;
}

// ── Сессии ──────────────────────────────────────────────────────────────────

/** Сессия = встреча РОПа по одной теме (метрике) с несколькими менеджерами. */
export interface TaskerSession {
  id: number;
  rop: TaskerPerson;
  metricId: string;
  metricLabel: string;
  /** ISO datetime */
  slotStart: string;
  /** 30 мин + 15 мин на каждого следующего менеджера. */
  durationMin: number;
  calendarEventId: number | null;
  taskIds: number[];
  managers: TaskerPerson[];
  /** «Провёл» (миграция 283): когда и кто отметил. Задачи сессии этим не закрываются. */
  heldAt?: string | null;
  heldBy?: string | null;
  /** Может отмечать «Провёл» и переносить: исполнитель сессии, его директор, админ. */
  canManage?: boolean;
}

/** PATCH /api/tasker/sessions/:id
 *  done — «Провёл»; undone — снять отметку; reschedule — новый слот (slotStart ISO, durationMin 5–480 — необязательно). */
export interface TaskerSessionPatchRequest {
  action: 'done' | 'undone' | 'reschedule';
  slotStart?: string;
  durationMin?: number;
}

export interface TaskerSessionPatchResponse {
  session: TaskerSession;
  /** Перенос: кто занят в новое время (не запрет — предупреждение). */
  availability?: TaskerAvailabilityResponse | null;
  /** Сохранено, но Битрикс пока не принял — повторим автоматически. */
  warning?: string | null;
}

// ── Обучения (сессия D; здесь — минимальная форма для ответа /tasks) ─────────

export interface TrainingEnrollment {
  eventId: number;
  title: string;
  /** ISO datetime */
  startsAt: string;
  durationMin: number;
  place: string | null;
  trainer: TaskerPerson | null;
  manager: TaskerPerson;
}

// ── Эндпоинты ───────────────────────────────────────────────────────────────

/** GET /api/tasker/tasks?view=board|week|today&from&to&managerId&ropId&metricId&mine=created|watch */
export type TaskerView = 'board' | 'week' | 'today';

export interface TaskerTasksQuery {
  view?: TaskerView;
  from?: string;
  to?: string;
  managerId?: number;
  ropId?: number;
  metricId?: string;
  mine?: 'created' | 'watch';
  /** Доска: «Выполнено за N дней» (отзыв Попова 21.12) — закрытые за N дней, отсечка «Очистить «Выполнено»» не действует. */
  doneDays?: number;
}

/** Варианты «Выполнено за …» на доске (?done=). */
export const TASKER_DONE_DAYS = [7, 30, 90] as const;

export interface TaskerTasksResponse {
  tasks: TaskerTask[];
  sessions: TaskerSession[];
  trainings: TrainingEnrollment[];
  /** Вхождения регулярных собраний в окне from–to (только «Неделя»/«Сегодня»; на доске — пусто). */
  meetings?: TaskerMeetingOccurrence[];
  /** Доска без ?done=: момент «Очистить «Выполнено» у всех» — закрытые до него скрыты (колонка показывает, как их вернуть). */
  doneClearedAt?: string | null;
}

/** POST /api/tasker/tasks */
export interface TaskerCreateRequest {
  managerIds: number[];
  metricId: string;
  period: TaskerPeriod;
  /** Цель; по умолчанию — среднее отдела из снимка (у каждого менеджера своё). */
  target?: number | null;
  /** Тело рекомендаций (обычный текст; BB-код допустим). */
  body: string;
  templateId?: number | null;
  /** ISO datetime или YYYY-MM-DD (тогда 18:00 МСК). */
  deadline: string;
  durationMin: number;
  slot?: { start: string } | null;
  /** Добавить в существующую сессию… */
  sessionId?: number | null;
  /** …или завести новую (слот обязателен). */
  newSession?: boolean;
  /** YYYY-MM-DD */
  controlDate: string;
  /** clientKey из GET /api/tasker/customers. Применяется к каждому менеджеру — берутся только его заказчики. */
  customersChecklist?: string[];
  trainingEventId?: number | null;
  /** Директор/админ: обойти лимит «≤3 открытых» (дубль метрики не обходится). */
  overrideLimits?: boolean;
  /** Теория (исполнитель — тренер из настроек) или практика (исполнитель — постановщик). Нет — 'practice'. */
  kind?: TaskerTaskKind;
  /** Постановщик (Bitrix user id) — из GET /api/tasker/creators. Нет — сам нажавший. Не от себя → нажавший
   *  добавляется наблюдателем; в БД creator_* = выбранный, creator_user_id = кто нажал. */
  creatorBitrixId?: number | null;
  /** «Практика»: исполнитель (Bitrix id) из executors GET /api/tasker/creators. Нет — РОП каждого менеджера
   *  (не нашёлся — постановщик). Собрание 26.11, п.1. */
  executorBitrixId?: number | null;
  /** «Практика»: несколько дат/слотов за одну постановку (п.4) — по задаче на каждую дату и менеджера.
   *  Заданы — поле slot игнорируется. */
  slots?: { start: string }[] | null;
  /** «Практика» без времени, только срок (п.5) — явная галочка; иначе время обязательно. */
  noTime?: boolean;
}

export type TaskerWarningCode =
  | 'duplicate_deal'
  | 'deal_not_found'
  | 'limit_open_tasks'
  | 'duplicate_metric'
  | 'not_enough_data'
  | 'bitrix_failed'
  | 'training_joined'
  | 'training_trainer_busy'
  | 'training_split'
  | 'training_auto'
  | 'training_queue'
  | 'time_conflict'
  | 'forbidden_manager'
  | 'no_snapshot';

export interface TaskerWarning {
  managerId: number | null;
  code: TaskerWarningCode;
  message: string;
}

export interface TaskerCreateResponse {
  created: TaskerTask[];
  warnings: TaskerWarning[];
}

/** POST /api/tasker/deal-tasks — задачи по сделкам из дриллдауна (по задаче на сделку). Право action.tasker.assign,
 *  менеджер сделки — в зоне постановщика. Лимит «≤ 3 открытых» не действует; дубль — вторая открытая задача по сделке. */
export interface TaskerDealCreateRequest {
  dealIds: number[];
  body: string;
  templateId?: number | null;
  /** ISO datetime или YYYY-MM-DD (тогда 18:00 МСК). К сроку — автопроверка сделки. */
  deadline: string;
  creatorBitrixId?: number | null;
}

/** GET /api/tasker/deal-tasks?dealIds=1,2 — снимки сделок для формы + открытые задачи по ним. */
export interface TaskerDealPreviewResponse {
  deals: (TaskerDealSnapshot & { allowed: boolean; openTaskId: number | null })[];
  /** Сделки, которых нет в sa.deals. */
  missing: number[];
}

/** Отметка «задача уже стоит» в строке сделки (дриллдаун отчёта, просьба РОПа 09.12). state: overdue — срок прошёл,
 *  review — менеджер сдал, ждёт приёмки, in_progress — остальное открытое. Если открытых несколько — самая свежая. */
export interface TaskerDealTaskMark {
  taskId: number;
  deadline: string;
  executorName: string | null;
  state: 'in_progress' | 'review' | 'overdue';
  /** Сколько всего открытых задач Задачника по сделке (дубли разрешены). */
  count: number;
}

/** «Ставилась раньше» (просьба РОПа 10.12): закрытые и отменённые задачи Задачника по сделке. */
export interface TaskerDealTaskPast {
  /** Сколько всего прошлых задач Задачника по сделке. */
  count: number;
  /** Последняя по постановке (в т.ч. отменённая). */
  last: {
    taskId: number;
    createdAt: string;
    /** Когда закрыта / отменена; null — дата неизвестна. */
    endedAt: string | null;
    /** done — закрыта в Битриксе (5, принята / завершена), rejected — отклонена (7), cancelled — отменена в Монолитике. */
    outcome: 'done' | 'rejected' | 'cancelled';
    /** Итог автопроверки к сроку (TASKER_VERDICT_LABELS), если был. */
    verdict: TaskerVerdict | null;
    creatorName: string | null;
    executorName: string | null;
  };
  /** Какую задачу открыть кликом: последняя НЕотменённая (отменённые окно Задачника не открывает — listTasks). */
  openTaskId: number | null;
}

/** GET /api/tasker/deal-tasks/status?dealIds=1,2 — только сделки, чей менеджер в зоне смотрящего.
 *  boards — задачи досок по сделке (ПП — проект повторных, БЧ — проекты больших сделок; из копии Битрикса):
 *  repeat/big — открытые, repeatClosed/bigClosed — завершённые/отклонённые («ставилась раньше»). */
export interface TaskerDealTaskStatusResponse {
  tasks: Record<number, TaskerDealTaskMark>;
  past: Record<number, TaskerDealTaskPast>;
  boards: Record<number, { repeat: number; big: number; repeatClosed: number; bigClosed: number }>;
  /** Сами задачи по сделке — список для отметок-ссылок (собрание 10.12: «нажимаю на БЧ 1 — нельзя перейти посмотреть,
   *  что там ответили»). Новые сверху; не больше 30 на сделку и источник (открытые Задачника — все). */
  items: Record<number, TaskerDealTaskItem[]>;
}

/** Задача по сделке в списке отметки: Задачник (tasker) или доска — ПП (repeat) / БЧ (big), id — задача Битрикса. */
export interface TaskerDealTaskItem {
  source: 'tasker' | 'repeat' | 'big';
  taskId: number;
  /** Название задачи Битрикса (доски); у Задачника — null. */
  title: string | null;
  createdAt: string;
  /** Закрыта / отменена; null — открыта или дата неизвестна. */
  endedAt: string | null;
  deadline: string | null;
  creatorName: string | null;
  executorName: string | null;
  /** Открытые: in_progress / review (ждёт приёмки, Битрикс 4) / overdue; прошлые: done (5) / rejected (7) / cancelled. */
  state: 'in_progress' | 'review' | 'overdue' | 'done' | 'rejected' | 'cancelled';
  verdict: TaskerVerdict | null;
  /** Окно открывается: отменённые задачи Задачника — нет (listTasks их не отдаёт). */
  openable: boolean;
}

/** GET /api/tasker/deal-tasks/board-task/:id — задача доски ПП/БЧ по сделке для окна поверх отчёта (только чтение). */
export interface TaskerBoardTaskView {
  id: number;
  source: 'repeat' | 'big';
  /** «Повторные продажи» / «Большие сделки НЦ» … */
  groupName: string;
  title: string;
  state: TaskerDealTaskItem['state'];
  dealId: number | null;
  createdAt: string | null;
  deadline: string | null;
  closedAt: string | null;
  creatorName: string | null;
  executorName: string | null;
  url: string;
  dealUrl: string | null;
  /** Результаты задачи Битрикса (что ответили), новые сверху, текст без BB. */
  results: { text: string; at: string | null }[];
  /** Описание задачи (BB-разметка, рисует BbText); null — Битрикс не отдал. */
  descriptionBb: string | null;
  chat: import('@/features/big-deals-kanban/engine/taskDetails').BigChatMessage[] | null;
  /** Bitrix id смотрящего — свои сообщения справа. */
  me: string | null;
  /** Битрикс не ответил — описание и чат не показаны, остальное из копии. */
  bitrixError: string | null;
}

/** PATCH /api/tasker/tasks/:id */
export interface TaskerPatchRequest {
  status?: TaskerPatchableStatus;
  /** Обязателен при status='done': «Что сделано» → комментарий в задачу Битрикса + tasker_tasks.done_note.
   *  Без status — дописать отчёт к задаче, закрытой без него (noReport). Минимум — doneNoteMin из /metrics. */
  doneNote?: string;
  /** «Укажите адрес объекта» (БЧ газобетон, 15.12): обязателен при завершении; «Париж» (самовывоз) — отказ. */
  objectAddress?: string;
  slot?: { start: string } | null;
  deadline?: string;
  /** Приёмка задачи с контролем (по сделке; «Практика» с 03.12) (status='review' / закрытая): accept — закрыть
   *  (approve из «ждёт контроля»); return — вернуть исполнителю в работу (comment и deadline — необязательны; правка владельца 07.12: «комментарий при возврате не обязателен»). */
  review?: { action: 'accept' | 'return'; comment?: string; deadline?: string };
  /** «Практика» на менеджере → исполнитель снова РОП менеджера (tasks.task.update RESPONSIBLE_ID; 07.12). */
  restoreRop?: true;
}

export interface TaskerPatchResponse {
  task: TaskerTask;
  /** Изменение сохранено, но Битрикс пока не принял — повторим автоматически. */
  warning?: string | null;
}

/** POST /api/tasker/snapshot */
export interface TaskerSnapshotRequest {
  managerIds: number[];
  metricId: string;
  period: TaskerPeriod;
  /** false — без «своего среднего за 6 мес.» (карточке нужно только значение; прогон за полгода — самый дорогой). */
  withOwnAvg?: boolean;
}

/** Ключ — managerId строкой (JSON). */
export type TaskerSnapshotResponse = Record<string, Snapshot>;

/** GET /api/tasker/metrics */
export interface TaskerMetricsResponse {
  metrics: TaskerMetric[];
  /** false — group_id проекта Задачника в Битриксе ещё не задан, создание вернёт ошибку. */
  bitrixConfigured: boolean;
  /** Тренер для задач «Теория» (tasker_settings.trainer, по умолчанию Будковский 2054). */
  trainer?: TaskerPerson | null;
  /** Минимум символов отчёта при закрытии задачи (tasker_settings 'done_note', по умолчанию 200). */
  doneNoteMin?: number;
}

/** GET /api/tasker/templates?metricId */
export interface TaskerTemplatesResponse {
  templates: TaskerTemplate[];
}

/** Шаблон в редакторе (GET /api/tasker/templates?all=1, право action.tasker.templates): вместе с архивом. */
export interface TaskerTemplateFull extends TaskerTemplate {
  /** false — в архиве (в форме задачи не показывается). */
  active: boolean;
  archivedAt: string | null;
  updatedAt: string | null;
  /** ФИО (или login) последнего правившего; null — базовый шаблон. */
  updatedBy: string | null;
}

export interface TaskerTemplatesFullResponse {
  templates: TaskerTemplateFull[];
  canEdit: boolean;
}

/** POST /api/tasker/templates (создать) и PATCH /api/tasker/templates/[id]. Тело — текст с BB-кодами
 *  [URL=…]…[/URL] и [IMG]…[/IMG]; в форме задачи [IMG] превращается в ссылку (Битрикс в описании задачи
 *  [IMG] не проверен). */
export interface TaskerTemplateSaveRequest {
  metricId?: string;
  title?: string;
  body?: string;
  sortOrder?: number;
  active?: boolean;
}

// ── Темы (конструктор, миграция 282) ─────────────────────────────────────────

/** GET /api/tasker/topics — все темы вместе с архивом (право action.tasker.templates). */
export interface TaskerTopicsResponse {
  topics: TaskerMetric[];
  canEdit: boolean;
}

/** POST /api/tasker/topics (создать) и PATCH /api/tasker/topics/[id] (kind/metricId/productGroupId/pgMeasure — только при создании). */
export interface TaskerTopicSaveRequest {
  kind?: TaskerTopicKind;
  /** id метрики каталога отчётов (kind = metric). */
  metricId?: string;
  /** sa.product_groups.id (kind = product_group). */
  productGroupId?: string;
  pgMeasure?: TaskerPgMeasure;
  /** Короткое название темы (по умолчанию — короткое имя метрики / имя группы). */
  label?: string;
  /** План разбора для РОПа («Практика»); '' — убрать. */
  practicePlan?: string | null;
  /** Игнорируется сервером: группа считается по категории метрики каталога (product — у товарной группы). */
  group?: TaskerMetricGroup;
  higherIsBetter?: boolean;
  /** Игнорируется сервером: формат — из каталога (dataType), у товарной группы — по замеру (сумма ₽ / доля %). */
  format?: TaskerMetric['format'];
  sortOrder?: number;
  /** false — в архив, true — вернуть. */
  active?: boolean;
}

/** GET /api/tasker/topics/catalog — из чего собирать темы. */
export interface TaskerTopicCatalogResponse {
  metrics: {
    id: string; name: string; shortName: string | null; category: string | null; format: TaskerMetric['format'];
    /** Направление, если его можно вывести надёжно (уже заведённая тема / узлы диагностики); null — неизвестно. */
    higherIsBetter: boolean | null;
    /** Уже заведена активной темой — её название (в каталоге имя другое: «Доля продажи повторных продаж, %» = тема
     *  «Доля повторных продаж»). Форма не даёт создать дубль, а предлагает открыть существующую. */
    existingTopic: string | null;
  }[];
  productGroups: { id: string; name: string; existingTopic: string | null; existingShare: string | null }[];
}

/** POST /api/tasker/templates/images (multipart `file`) → абсолютная ссылка на картинку. */
export interface TaskerTemplateImageResponse {
  id: string;
  url: string;
}

/** GET /api/tasker/customers?managerId — открытое окно (22 дня) + ровно 1 отгрузка. */
export interface TaskerCustomer {
  clientKey: string;
  title: string;
  crmUrl: string | null;
  /** Дата первой (единственной) отгрузки, YYYY-MM-DD. */
  shippedAt: string | null;
  /** Сколько дней осталось в окне. */
  daysLeft: number | null;
  revenue: number | null;
}

export interface TaskerCustomersResponse {
  customers: TaskerCustomer[];
}

/** GET /api/tasker/sessions?ropId&metricId&from&to */
export interface TaskerSessionsResponse {
  sessions: TaskerSession[];
}

/** Тело ошибки любого эндпоинта. code='not_configured' — не задан проект Задачника. */
export interface TaskerErrorResponse {
  error: string;
  code?: 'not_configured' | 'forbidden' | 'bad_request' | 'limit' | 'bitrix';
}

/** GET /api/tasker/managers — кому текущий пользователь может ставить задачи (срез canSeeManager). */
export interface TaskerManagerOption {
  id: number;
  name: string;
  deptName: string | null;
}

export interface TaskerManagersResponse {
  managers: TaskerManagerOption[];
}

// ── Регулярные собрания (TASKER_SPEC.md «Регулярные собрания», миграция 278) ──────────────

/** Повтор. Дни недели — ISO: 1 = пн … 7 = вс. */
export type TaskerRecurrence =
  | { kind: 'weekdays' }
  | { kind: 'weekly'; days: number[] }
  | { kind: 'biweekly'; days: number[] }
  | { kind: 'monthly_day'; day: number }
  | { kind: 'monthly_nth'; nth: 1 | 2 | 3 | 4 | -1; weekday: number };

export type TaskerCalendarState = 'pending' | 'synced' | 'failed';

export interface TaskerMeeting {
  id: number;
  title: string;
  agenda: string;
  organizer: TaskerPerson;
  /** YYYY-MM-DD — дата начала серии */
  startDate: string;
  /** HH:MM по МСК */
  startTime: string;
  durationMin: number;
  recurrence: TaskerRecurrence;
  /** «по будням в 10:00», «по пн и чт», «2-й вторник месяца»… */
  recurrenceLabel: string;
  untilDate: string | null;
  place: string | null;
  departments: { id: string; name: string }[];
  people: TaskerPerson[];
  /** Итоговый состав: люди отделов + отдельные люди (без организатора). */
  participants: TaskerPerson[];
  /** Отменённые вхождения (YYYY-MM-DD). */
  cancelledDates: string[];
  cancelledAt: string | null;
  /** Ближайшие вхождения (до 8), с отметкой отмены. */
  upcoming: { date: string; startsAt: string; cancelled: boolean }[];
  calendar: { state: TaskerCalendarState; error: string | null; eventId: number | null; mode: 'rrule' | 'rolling' };
  /** Текущий пользователь может править/отменять. */
  canEdit: boolean;
  createdBy: string | null;
  /** Шаблон опроса после вхождения (ТЗ 30.11 п.8, миграция 307). Отдаётся только админам+ (РОПу об опросе не сообщаем):
   *  undefined — поле не видно этому пользователю, null — опроса нет. */
  pollTemplateId?: number | null;
  /** Текущему пользователю видны опросы этого собрания (админы+ и директор, не организатор). */
  pollsVisible?: boolean;
}

/** Одно вхождение собрания — для «Недели»/«Сегодня». */
export interface TaskerMeetingOccurrence {
  meetingId: number;
  date: string;
  /** ISO datetime начала */
  startsAt: string;
  durationMin: number;
  title: string;
  place: string | null;
  organizer: TaskerPerson;
  participantsCount: number;
  recurrenceLabel: string;
  cancelled: boolean;
}

/** POST /api/tasker/meetings, PATCH /api/tasker/meetings/:id (PATCH — любые поля). */
export interface TaskerMeetingInput {
  title: string;
  agenda?: string;
  /** Организатор — Bitrix ID; по умолчанию создатель. Выбрать другого может директор/админ. */
  organizerId?: number | null;
  startDate: string;
  startTime: string;
  durationMin?: number;
  recurrence: TaskerRecurrence;
  untilDate?: string | null;
  place?: string | null;
  departmentIds?: string[];
  personIds?: number[];
  /** Шаблон опроса (только админы+); null — без опроса; не передан — не трогать. */
  pollTemplateId?: number | null;
}

/** GET /api/tasker/meetings?from&to — серии (видимые) + вхождения в окне. */
export interface TaskerMeetingsResponse {
  meetings: TaskerMeeting[];
  occurrences: TaskerMeetingOccurrence[];
}

export interface TaskerMeetingResponse {
  meeting: TaskerMeeting;
}

/** POST /api/tasker/meetings/:id/occurrences — отменить/вернуть одно вхождение. */
export interface TaskerOccurrenceRequest {
  date: string;
  cancelled: boolean;
}

/** POST /api/tasker/meetings/preview — состав до сохранения (собрание 30.11 п.6). */
export interface TaskerMeetingPreviewResponse {
  participants: TaskerPerson[];
}

/** Больше стольких участников — форма собрания переспрашивает «точно весь департамент?». */
export const MEETING_CONFIRM_OVER = 20;

/** GET /api/tasker/meetings/options — справочники формы. */
export interface TaskerMeetingOptionsResponse {
  departments: { id: string; name: string; path: string | null }[];
  people: TaskerManagerOption[];
  /** Можно выбрать организатором другого (директор/админ). */
  canPickOrganizer: boolean;
  /** Bitrix ID текущего пользователя (организатор по умолчанию). */
  selfBitrixId: number | null;
  /** Активные шаблоны опроса — только админам+ (поле «Шаблон опроса»); нет поля — не показывать. */
  pollTemplates?: { id: number; title: string }[];
}

/** GET /api/tasker/creators?managerIds=1,2 — кого можно указать постановщиком. */
export interface TaskerCreatorOption {
  id: number;
  name: string;
  /** self — сам пользователь; rop — РОП выбранных менеджеров (или любой, для директора/админа); director — директор по продажам. */
  role: 'self' | 'rop' | 'director';
  hint: string | null;
}

export interface TaskerCreatorsResponse {
  creators: TaskerCreatorOption[];
  /** Bitrix id самого пользователя (дефолт поля); null — аккаунт не связан с Битриксом. */
  selfId: number | null;
  /** Исполнители «Практики» (п.1 собрания 26.11): постановщики + РОПы выбранных менеджеров. */
  executors?: TaskerCreatorOption[];
  /** РОП каждого выбранного менеджера (исполнитель по умолчанию); null — не нашли. */
  ropByManager?: Record<string, number | null>;
}

// ── Проверка занятости (наложение времени при планировании) ─────────────────────────────

export type TaskerBusySource = 'bitrix' | 'session' | 'training' | 'meeting' | 'task';

export interface TaskerBusyInterval {
  /** ISO */
  start: string;
  /** ISO */
  end: string;
  /** Название события; для людей вне зоны пользователя — обобщённое («занят»). */
  title: string;
  source: TaskerBusySource;
  /** Событие на весь день (отпуск, выходной в календаре). */
  allDay?: boolean;
  /** Куда перейти, чтобы разобраться с пересечением: событие календаря Битрикса (портал), задача Задачника,
   *  занятие, собрание. null — источник скрыт (человек вне зоны) или ссылки нет. Абсолютный URL — портал Битрикса. */
  url?: string | null;
}

/** POST /api/tasker/availability. Свои события при правке — в exclude (не конфликт сами с собой). */
/** POST /api/tasker/busy — лента занятости формы «Практики» (собрание 26.11, п.3). */
export interface TaskerBusyDaysRequest {
  bitrixIds: number[];
  /** YYYY-MM-DD (МСК) — первый день ленты. */
  from: string;
  /** Сколько календарных дней (1–10). */
  days: number;
}

export interface TaskerBusyDaysResponse {
  people: { id: number; name: string; busy: TaskerBusyInterval[] }[];
  bitrixChecked: boolean;
  from: string;
  to: string;
}

export interface TaskerAvailabilityRequest {
  bitrixIds?: number[];
  /** Отделы целиком (uuid, с поддеревом) — для формы собрания. */
  departmentIds?: string[];
  /** Добавить текущего пользователя (организатор/тренер по умолчанию). */
  includeSelf?: boolean;
  slots: { start: string; end: string }[];
  exclude?: { meetingId?: number | null; trainingEventId?: number | null; sessionId?: number | null; taskId?: number | null };
}

export interface TaskerAvailabilityPerson {
  id: number;
  name: string;
  conflicts: (TaskerBusyInterval & { slotIndex: number })[];
}

export interface TaskerAvailabilityResponse {
  /** Только занятые (с конфликтами), по алфавиту. */
  busy: TaskerAvailabilityPerson[];
  /** Сколько людей проверено. */
  checkedCount: number;
  /** false — календарь Битрикса не ответил: показаны только события Монолитики. */
  bitrixChecked: boolean;
}

// ── Резюме по менеджеру (собрание 14.12, п.6, вариант (b) владельца) ─────────────────────────────

/** Показатель менеджера против отдела за последний полный месяц. gap — отклонение: п.п. у процентов, % у сумм и
 *  счётчиков; со знаком «лучше(+)/хуже(−)» с учётом направления показателя. */
export interface TaskerSummaryMetric {
  metricId: string;
  label: string;
  format: TaskerMetric['format'];
  higherIsBetter: boolean;
  value: number | null;
  deptAvg: number | null;
  /** Отклонение в единицах gapUnit: + лучше отдела, − хуже. null — сравнить не с чем. */
  gap: number | null;
  gapUnit: 'pp' | 'pct';
  enoughData: boolean;
}

export interface TaskerSummaryFeedback { eventId: number; title: string; at: string; trainer: string | null; text: string; taskerTaskId: number | null }

export interface TaskerSummaryTestMistakes {
  assignmentId: number;
  testTitle: string;
  submittedAt: string | null;
  correct: number | null;
  total: number | null;
  scorePercent: number | null;
  passed: boolean | null;
  /** Вопросы с ошибкой / без ответа (лучшая попытка), по порядку. */
  wrong: { n: number; text: string; empty: boolean }[];
}

export interface TaskerSummaryTask {
  id: number;
  kind: TaskerTaskKind;
  metricLabel: string;
  format: TaskerMetric['format'];
  createdAt: string;
  controlDate: string;
  creatorName: string | null;
  before: number | null;
  target: number | null;
  measured: number | null;
  verdict: TaskerVerdict | null;
  /** Открыта: не закрыта в Битриксе и без итога замера. */
  open: boolean;
}

/** GET /api/tasker/managers/:id/summary — карточка «Резюме по менеджеру». Только руководителям (не сам менеджер). */
export interface TaskerManagerSummary {
  manager: { id: number; name: string; deptName: string | null };
  /** Период сравнения — последний полный календарный месяц. */
  period: TaskerPeriod;
  /** Проседающие против отдела, худшие первыми (не больше 5). */
  weak: TaskerSummaryMetric[];
  /** Сколько показателей шаблонов сравнили (с данными) и сколько не хуже отдела. */
  compared: number;
  okCount: number;
  /** Показатели, которые не удалось посчитать (сбой отчёта) — честно, не молча. */
  failed: string[];
  feedback: TaskerSummaryFeedback[];
  tests: TaskerSummaryTestMistakes[];
  tasks: TaskerSummaryTask[];
}

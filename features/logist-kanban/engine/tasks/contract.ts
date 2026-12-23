// Контракт движка канбана запросов логистам v2 — ПОВЕРХ ЗАДАЧ БИТРИКСА (LOGIST_REQUESTS_SPEC.md, «v2 (04.12)»).
// Только типы и константы без зависимостей: модуль импортирует UI (клиентский код).
//
// Запрос = задача Битрикса, которую создаёт бизнес-процесс в одном из проектов снабжения (logist_queues.group_id).
// Статус храним НЕ у себя — читаем из Битрикса: открытые живьём (REST, снимок 2–3 мин), закрытые — копия
// sa.bitrix_task_current. Колонки доски (17.12, как «[MLT] Канбан логиста» в Битриксе) — статус × тип запроса, затем
// «Свои задачи», «Дебиторка», «Курьеры», «Коррекция» (открытые задачи логистов вне проектов снабжения, sections.ts).
//
// Роуты (app/api/logist-kanban/v2/*):
//   GET  /board?project=&logist=&manager=&status=&from=&to=&q=&view=board|deals  → LogistBoardResponse
//   GET  /my?days=90                                                               → LogistMyResponse
//   GET  /deal/{dealId}                                                            → LogistDealResponse
//   GET  /task/{id}                                                                → LogistTaskDetailsResponse
//   GET  /task/{id}/file/{fileId}                                                  → файл из чата задачи (поток)
//   POST /task/{id}/action   body LogistTaskAction                                 → LogistActionResponse
//   POST /upload             multipart files                                       → { files: { token, name }[] }
// Ошибки — { error: string, code?: LogistErrorCode } c HTTP-статусом.

// ── статусы Битрикса и колонки ───────────────────────────────────────────────

/** STATUS задачи Битрикса: 1 новая, 2 ждёт выполнения, 3 выполняется, 4 ждёт контроля, 5 завершена, 6 отложена, 7 отклонена. */
import type { CompetitorEdit, DescField, DescProductRow } from './description';

export type BxTaskStatus = 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** Колонки доски по статусам Битрикса. */
export type LogistColumnKey = 'new' | 'in_work' | 'control' | 'done';

// Подписи — те же слова, что в заголовках колонок доски (STATUS_TITLE ниже, названия зафиксировал владелец): один словарь
// статусов на колонки, фильтр «Статус запроса» и бейдж окна задачи (аудит 19.12, п. 1.4). «Завершены» — за период фильтра.
export const LOGIST_COLUMNS: readonly { key: LogistColumnKey; title: string; statuses: readonly BxTaskStatus[] }[] = [
  { key: 'new', title: 'Новые', statuses: [1, 2] },
  { key: 'in_work', title: 'Выполняются', statuses: [3, 6] },
  { key: 'control', title: 'Сделаны', statuses: [4] },
  { key: 'done', title: 'Завершены', statuses: [5, 7] },
] as const;

/** Вкладка «Сделки»: исход сделки задачи из sa.deals (sold_at → проданы, lost_at без sold_at → забракованы). */
export type LogistDealOutcome = 'sold' | 'lost';
export const LOGIST_DEAL_COLUMNS: readonly { key: LogistDealOutcome; title: string }[] = [
  { key: 'sold', title: 'Проданы' },
  { key: 'lost', title: 'Забракованы' },
] as const;

export type LogistView = 'board' | 'deals';

// ── разделы доски (17.12: «как [MLT] Канбан логиста» в Битриксе) ────────────

/** Откуда задача на доске: запрос (проекты снабжения) или одна из колонок «не запросов». */
export type LogistSection = 'request' | 'own' | 'debt' | 'couriers' | 'correction';
export type LogistExtraSection = Exclude<LogistSection, 'request'>;

/** Тип запроса = стадия сделки, с которой БП поставил задачу. Признак — поле задачи БП: UF_DEAL_STATUS_HAS_BETTER_PRICE_TIME
 *  («Есть цена дешевле») / UF_DEAL_STATUS_SENT_REQUEST_TIME («запрос снабженцу»), ровно одно из двух (17.12: 326 / 1302 из
 *  1638 задач месяца). Нет ни одного (задача руками, 10 из 1638) — по таблице товаров описания: «Цена конкурента» > 0 и
 *  ниже «Нашей цены» → «Есть цена дешевле» (engine/tasks/description.ts requestMetaOf). */
export type LogistRequestKind = 'cheaper' | 'supply';

export const REQUEST_KIND_LABEL: Record<LogistRequestKind, string> = { cheaper: 'Есть цена дешевле', supply: 'запрос снабженцу' };

/** Колонки «не запросов»: открытые задачи логистов вне проектов снабжения. Правило отбора — engine/tasks/sections.ts. */
export const LOGIST_EXTRA_COLUMNS: readonly { key: LogistExtraSection; title: string }[] = [
  { key: 'own', title: 'Свои задачи' },
  { key: 'debt', title: 'Дебиторка' },
  { key: 'couriers', title: 'Курьеры' },
  { key: 'correction', title: 'Коррекция' },
] as const;

/** Колонка доски: запросы — «статус:тип», остальное — раздел. */
export type LogistBoardColumnKey = `${LogistColumnKey}:${LogistRequestKind}` | LogistExtraSection;

const STATUS_TITLE: Record<LogistColumnKey, string> = { new: 'Новые', in_work: 'Выполняются', control: 'Сделаны', done: 'Завершены' };

/** Порядок колонок как в Битриксе: статус × тип запроса, затем «не запросы». */
export const LOGIST_BOARD_COLUMNS: readonly { key: LogistBoardColumnKey; title: string; status?: LogistColumnKey; kind?: LogistRequestKind; section: LogistSection }[] = [
  ...LOGIST_COLUMNS.flatMap(c => (['cheaper', 'supply'] as const).map(k => ({
    key: `${c.key}:${k}` as LogistBoardColumnKey, title: `${STATUS_TITLE[c.key]} (${REQUEST_KIND_LABEL[k]})`, status: c.key, kind: k, section: 'request' as const,
  }))),
  ...LOGIST_EXTRA_COLUMNS.map(c => ({ key: c.key as LogistBoardColumnKey, title: c.title, section: c.key as LogistSection })),
];

// ── плитки-метрики над доской ───────────────────────────────────────────────

/** Метрики по ЗАПРОСАМ текущего среза фильтров (логист, проект, менеджер, поиск) за период. Длительности — медиана
 *  в рабочих часах (будни 09–18 МСК, методика Пульта снабжения), null — нет ни одной задачи с таким событием. */
export interface LogistBoardMetrics {
  /** Поставлены в периоде. */
  created: number;
  /** Возобновлены в периоде: после ответа («ждёт контроля») или закрытия вернулись в работу. */
  reopened: number;
  /** Скорость взятия: постановка → первый переход «в работу» (начал выполнение). */
  takeHours: number | null;
  takeN: number;
  /** Скорость ответа: постановка → первый ответ-результат (переход в «ждёт контроля»). */
  answerHours: number | null;
  answerN: number;
  /** Скорость выполнения: постановка → закрытие (ответ принят). */
  doneHours: number | null;
  doneN: number;
  /** Сумма продаж: сделки запросов, проданные в периоде (sa.deals.amount, сделка считается один раз). */
  salesSum: number | null;
  salesDeals: number;
}

// ── люди, сделка ────────────────────────────────────────────────────────────

export interface LogistPerson { id: string; name: string }

export interface LogistDealRef {
  id: number;
  url: string;
  /** Название сделки в Битриксе (обычно — имя заказчика). */
  title: string | null;
  amount: number | null;
  /** Сумма сделки по sa.deals (для «Суммы продаж»); null — нет в копии. */
  soldAmount?: number | null;
  stageName: string | null;
  /** Исход по sa.deals; null — сделка открыта (или sa.deals недоступна). */
  outcome: LogistDealOutcome | null;
  outcomeAt: string | null;
}

// ── заголовок задачи БП ─────────────────────────────────────────────────────

/** Разобранный заголовок «Товарная группа | объём | адрес…» (бизнес-процесс режет адрес «…»).
 *  Бывает свободный текст (менеджер переписал) — тогда free = true, productGroup/volume/address = null. */
export interface LogistTitle {
  /** Исходный заголовок целиком. ПДн (адрес, бывает телефон) — только в ответах API, не в логах/снимке/боте. */
  raw: string;
  productGroup: string | null;
  /** «24 м3», «500 шт», «Не назвал объём»… */
  volume: string | null;
  address: string | null;
  /** Адрес «Париж…» — самовывоз (правило проекта), не адрес доставки. */
  pickup: boolean;
  free: boolean;
}

// ── задача-запрос ───────────────────────────────────────────────────────────

/** Какие действия доступны смотрящему над задачей (считает движок, UI только рисует кнопки). */
export interface LogistCan {
  /** Стать исполнителем: логист проекта задачи / руководитель логистов; задача не завершена и не на нём. */
  take: boolean;
  /** Сообщение в чат (и файлы): любой, кто видит задачу. */
  message: boolean;
  /** Ответ-результат (сообщение → результат → завершить): исполнитель, задача открыта и не «ждёт контроля». */
  answer: boolean;
  /** Вопрос менеджеру (просто сообщение, статус не меняется): исполнитель, задача открыта. */
  ask: boolean;
  /** Вернуть на доработку: постановщик, задача «ждёт контроля». */
  return: boolean;
  /** Принять ответ (закрыть): постановщик, задача «ждёт контроля». */
  accept: boolean;
  /** Вписать «Цену конкурента» в таблицу товаров: постановщик (менеджер), запрос не завершён. */
  competitor: boolean;
  /** Переназначить на другого логиста: руководитель логистов, задача не завершена. */
  reassign: boolean;
}

export interface LogistCycles {
  /** Номер текущего цикла: 1 + число возвратов. */
  n: number;
  /** Возвраты «ждёт контроля → в работу» (по событиям Битрикса). null — событий нет/недоступны. */
  returns: number | null;
  /** Первый переход в «ждёт контроля» (первый ответ) и последний. */
  firstAnswerAt: string | null;
  lastAnswerAt: string | null;
  /** Первый переход «в работу» (3) — для «скорости взятия». У живых задач — ещё и DATE_START Битрикса. */
  startedAt?: string | null;
  /** Последнее возобновление: из «ждёт контроля»/закрытой обратно в открытую. */
  reopenedAt?: string | null;
}

export interface LogistResult {
  text: string;
  at: string | null;
  authorId: string | null;
}

export interface LogistTask {
  id: number;
  url: string;
  /** Раздел доски: запрос или задача логиста вне проектов снабжения (свои, дебиторка, курьеры, коррекция). */
  section: LogistSection;
  /** Тип запроса (только у запросов). null — описание недоступно. */
  requestKind: LogistRequestKind | null;
  /** «Сумма товаров» из описания БП (Общая сумма по всем товарам). */
  goodsSum: number | null;
  /** Проект Битрикса (у запроса — очередь снабжения; у своих задач id 0 — «Без проекта»). */
  project: { id: number; name: string; region: string | null };
  title: LogistTitle;
  deal: LogistDealRef | null;
  /** Заказчик — название компании/контакта, если известно (в карточке точнее, на доске — из сделки). */
  client: string | null;
  /** Постановщик — менеджер (BP ставит от его имени). */
  manager: LogistPerson | null;
  /** Исполнитель — логист. */
  logist: LogistPerson | null;
  auditors: string[];
  accomplices: string[];
  bxStatus: BxTaskStatus;
  column: LogistColumnKey;
  /** Контроль постановщика (TASK_CONTROL=Y): complete от исполнителя → «ждёт контроля». */
  taskControl: boolean;
  deadlineAt: string | null;
  overdue: boolean;
  createdAt: string;
  changedAt: string | null;
  /** Переход в текущий статус (STATUS_CHANGED_DATE Битрикса): у «ждут контроля» — когда логист ответил; по нему
   *  колонки «Сделаны» режутся периодом (решение владельца 17.12). У истории — null. */
  statusChangedAt?: string | null;
  closedAt: string | null;
  /** Последняя активность (в т.ч. чат) — индикатор «новое». */
  activityAt: string | null;
  cycles: LogistCycles;
  /** Последнее живое сообщение чата — от исполнителя (вопрос), постановщик ещё не ответил. Только у открытых. */
  waitingManager: boolean;
  /** Последний результат задачи (tasks.task.result / results копии). Только у ответивших. */
  result: LogistResult | null;
  /** Откуда строка: живой снимок REST или копия БД (закрытые/история). */
  source: 'live' | 'history';
  can: LogistCan;
  /** Поиск «по всем параметрам» (17.12, engine/tasks/search.ts): описание запроса, ответ, товары сделки — строкой;
   *  телефоны — только цифрами. Только на сервере: в ответ не уходят (board.ts withCan). */
  search?: string;
  phones?: string[];
}

// ── доска ───────────────────────────────────────────────────────────────────

export interface LogistBoardFilters {
  /** group_id проектов. */
  projects?: number[];
  /** bitrix id исполнителей. */
  logists?: string[];
  /** bitrix id постановщиков. */
  managers?: string[];
  statuses?: LogistColumnKey[];
  /** Период для «Завершены за период» и вкладки «Сделки» (YYYY-MM-DD, МСК). По умолчанию — последние 7 дней. */
  from?: string;
  to?: string;
  /** Поиск по всем параметрам (engine/tasks/search.ts): № задачи/сделки, телефон по цифрам, слова где угодно. */
  q?: string;
}

export interface LogistColumnData<K extends string = LogistColumnKey> {
  key: K;
  title: string;
  count: number;
  tasks: LogistTask[];
}

export interface LogistViewer {
  bitrixId: string | null;
  isLogist: boolean;
  isLogistLead: boolean;
  /** Видит все задачи (руководство/админ). */
  all: boolean;
}

export interface LogistProjectRef { id: number; name: string; region: string | null; section?: LogistSection }

export interface LogistBoardResponse {
  view: LogistView;
  columns: LogistColumnData<LogistBoardColumnKey>[] | LogistColumnData<LogistDealOutcome>[];
  /** Плитки над доской (по запросам среза). */
  metrics: LogistBoardMetrics;
  filters: Required<Pick<LogistBoardFilters, 'from' | 'to'>> & LogistBoardFilters;
  /** Варианты для фильтров: только то, что видно смотрящему. */
  options: { projects: LogistProjectRef[]; logists: LogistPerson[]; managers: LogistPerson[] };
  viewer: LogistViewer;
  /** Проекты колонок «не запросов», найденные в Битриксе по названию (пусто — не нашлись / Битрикс не ответил). */
  sections: Record<LogistExtraSection, LogistProjectRef[]>;
  /** Время снимка открытых задач и признак, что он старше 3 мин (идёт фоновая пересборка). */
  snapshotAt: string;
  stale: boolean;
}

// ── «мои» (менеджер), задачи сделки ─────────────────────────────────────────

export interface LogistMyResponse {
  /** Все задачи, где смотрящий — постановщик: открытые + закрытые за `days` дней. Новые сверху. */
  tasks: LogistTask[];
  days: number;
  counts: Record<LogistColumnKey, number> & { waitingMe: number };
  viewer: LogistViewer;
}

export interface LogistDealResponse {
  dealId: number;
  /** Задачи проектов снабжения по сделке, видимые смотрящему. Новые сверху. */
  tasks: LogistTask[];
  /** Сколько задач по сделке скрыто видимостью (чтобы не думали, что их нет). */
  hidden: number;
  viewer: LogistViewer;
}

// ── карточка задачи ─────────────────────────────────────────────────────────

export interface LogistChatFile {
  /** id файла Диска. */
  id: string;
  name: string;
  /** Открыть через Монолитику: /api/logist-kanban/v2/task/{taskId}/file/{id}. */
  url: string;
}

export interface LogistChatMessage {
  id: number;
  authorId: string;
  author: string | null;
  at: string;
  /** Текст без BB-кодов. */
  text: string;
  /** BB-исходник (даты подставлены) — для BbText в UI. */
  bb: string;
  system: boolean;
  /** Сообщение помечено результатом задачи (tasks.task.result.addfromchatmessage). */
  isResult: boolean;
  edited?: boolean;
  files?: LogistChatFile[];
}

export interface LogistTaskDetails {
  task: LogistTask;
  /** Описание задачи без BB (ПДн — не логировать). */
  description: string;
  /** Поля описания БП: «Клиент», «Продукция из товаров», «Адрес»… Табличные ([TABLE]) — с table (шапка + строки),
   *  разбор — engine/tasks/description.ts (10.12: раньше таблица склеивалась в строку). */
  fields: DescField[];
  /** Позиции из таблиц описания (товары и услуги) — числами; для блока «Поставщики и закупки». */
  products: DescProductRow[];
  /** Все результаты задачи, старые сверху. */
  results: LogistResult[];
  /** Лента чата задачи (последние 50 сообщений), старые сверху. Пусто — у задачи нет чата (старый вид). */
  chat: LogistChatMessage[];
  chatId: number | null;
}

export interface LogistTaskDetailsResponse extends LogistTaskDetails { viewer: LogistViewer }

// ── действия ────────────────────────────────────────────────────────────────

/** attachments — токены из POST /v2/upload (живут 30 мин). */
export type LogistTaskAction =
  | { type: 'take' }
  | { type: 'message'; text?: string; attachments?: string[] }
  | { type: 'answer'; text: string; attachments?: string[] }
  | { type: 'ask'; text: string; attachments?: string[] }
  | { type: 'return'; text?: string; attachments?: string[] }
  | { type: 'accept'; text?: string }
  | { type: 'reassign'; logistId: string; text?: string }
  /** Цены конкурента по строкам товаров (engine/tasks/description.ts setCompetitorPrices). */
  | { type: 'competitor'; prices: CompetitorEdit[] };

export type LogistActionType = LogistTaskAction['type'];

export type LogistErrorCode =
  /** Нет OAuth-токена нажавшего: «откройте Монолитику из Битрикса» (ответ-результат вебхуком не пишем). */
  | 'no_token'
  | 'forbidden'
  | 'not_found'
  | 'invalid'
  /** Битрикс не ответил вовремя: запрос мог пройти — сначала обновить карточку. */
  | 'unsure'
  | 'bitrix';

export interface LogistActionResponse {
  ok: true;
  /** Свежая задача после действия (null — не удалось перечитать). */
  task: LogistTask | null;
  /** Действие не понадобилось: статус уже сменили в Битриксе (например, задачу уже закрыли). */
  noop?: string;
  warnings?: string[];
}

export interface LogistApiError { error: string; code?: LogistErrorCode }

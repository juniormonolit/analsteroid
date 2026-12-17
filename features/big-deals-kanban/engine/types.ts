// КОНТРАКТ между движком (engine/*, app/api/big-deals-kanban/route.ts), экраном (ui/BigDealsKanbanPage.tsx)
// и карточкой задачи/действиями (ui/TaskDrawer.tsx, app/api/big-deals-kanban/action/route.ts).
// Меняешь — согласуй с остальными частями (BIG_DEALS_KANBAN_SPEC.md).
import type { BigColumnKey } from './config';

/** Статус задачи для карточки. Битрикс: 1 новая, 2 ждёт выполнения, 3 выполняется, 4 ждёт контроля,
 *  5 завершена, 6 отложена; «не просмотрена» — subStatus -2 / status_view -2. */
export type BigTaskState = 'unread' | 'pending' | 'in_progress' | 'control' | 'done' | 'deferred';

export interface BigPerson { id: string; name: string }

export interface BigDealInfo {
  id: number;
  title: string;
  /** OPPORTUNITY сделки, ₽. */
  amount: number;
  stageId: string;
  stageName: string;
  /** Цвет стадии из Битрикса (crm.status EXTRA.COLOR) — РОПы 18.11: «стадию подсвечивать цветом, как в сделке». */
  stageColor?: string | null;
  /** Воронка: 0/2 — частные лица, 1/3 — стройкомпании (шаблон вопросов под стадию). */
  categoryId?: number | null;
  /** Дата создания сделки (ISO) — РОПы 18.11: «от какой даты сделка». */
  createdAt?: string | null;
  /** Когда сделка встала в текущую стадию (MOVED_TIME, ISO) — Осипов 24.11: «надо бы дату изменения этапа сделки». */
  stageAt?: string | null;
  /** Сделка закрыта: won | lost | null (в работе). */
  closed: 'won' | 'lost' | null;
  assigned: BigPerson | null;
  /** «Дело на» — ближайшее открытое дело менеджера по сделке (Попов 07.12). Определение — общее с колонкой
   *  «Дело на» отчётов (lib/reports/nextActivity.ts). undefined/null — неизвестно (БД недоступна, сделки нет в sa.deals). */
  nextActivity?: BigNextActivity | null;
  contactId: number | null;
  companyId: number | null;
  url: string;
}

export interface BigNextActivity {
  /** Срок ближайшего открытого дела (ISO); null — открытых дел со сроком нет (или сделка закрыта). */
  at: string | null;
  /** Тип дела по-русски («Звонок», «Дело»…). */
  type: string | null;
  /** Тема дела из Битрикса. */
  name: string | null;
}

export interface BigCallStats {
  /** Звонков по сделке после постановки задачи (va.calls, failed_at_stage IS NULL). */
  total: number;
  /** Из них разговоров > 20 с. */
  talks: number;
  /** Суммарная длительность разговоров, с. */
  talkSeconds: number;
  lastAt: string | null;
}

/** Связанная задача по той же сделке ВНЕ проектов больших сделок (логист, снабженец, «есть дешевле»…). */
export interface BigRelatedTask {
  id: number;
  title: string;
  groupName: string | null;
  state: BigTaskState;
  responsible: BigPerson | null;
  changedAt: string | null;
  url: string;
  /** К чему из клиента привязана задача («эта сделка», «сделка № …», «контакт», «компания») — окно повторки. */
  scope?: string | null;
}

export interface BigTaskCard {
  id: number;
  title: string;
  groupId: number;
  groupShort: string;
  /** Стадия проекта в Битриксе (id и исходное название) и колонка общей сетки. */
  stageId: number;
  stageTitle: string;
  column: BigColumnKey;
  state: BigTaskState;
  responsible: BigPerson;
  creator: BigPerson;
  auditors: string[];
  createdAt: string;
  changedAt: string | null;
  closedAt: string | null;
  deadlineAt: string | null;
  /** Когда задача попала в текущую колонку (свой журнал в Redis; до первого наблюдения — changedAt/createdAt). */
  inColumnSince: string;
  daysInColumn: number;
  /** Дольше порога STUCK_DAYS. */
  stuck: boolean;
  /** Менеджер не назначен: исполнитель — сам постановщик, который раздаёт задачи другим (кнопка «Нераспределённые»). */
  unassigned?: boolean;
  /** Товарная группа сделки (sa.deals.head_group_name, решение владельца 18.11); БД недоступна — часть названия задачи до «|». */
  productGroup: string | null;
  /** Все товарные группы сделки (head-группа + группы товаров, без услуг/доставки) — для фильтра. */
  productGroups: string[];
  /** Сумма из задачи (поле «Общая сумма» описания), если сделки нет. */
  taskAmount: number | null;
  /** Клиент из описания задачи («Клиент: …») — для поиска и показа. */
  client?: string | null;
  deal: BigDealInfo | null;
  calls: BigCallStats | null;
  related: BigRelatedTask[];
  url: string;
  /** Активность задачи в Битриксе (ACTIVITY_DATE) и id её чата — для индикатора «новое» (engine/fresh.ts). */
  activityAt?: string | null;
  chatId?: number | null;
  /** Что нового для СМОТРЯЩЕГО с его прошлого открытия карточки (владелец 25.11) — считается на запрос доски. */
  fresh?: BigFresh | null;
  /** Комментарий РОПа к карточке (big_task_notes, Осипов 25.11) — виден в карточке и на доске. */
  note?: BigTaskNote | null;
  /** Поиск «по слову» (владелец 14.12): товары сделки, товарные группы, текст описания задачи — уже в нижнем
   *  регистре, ё→е, без BB-кодов (searchTextOf, собирается при сборке снимка). Только на сервере: в ответ доски
   *  не уходит (publicCard). */
  search?: string;
  /** Поиск по полям сделки, которых нет на карточке (17.12): адрес, «для каких целей», комментарий сделки, РОП
   *  исполнителя — searchExtraOf. Только на сервере (publicCard). */
  searchExtra?: string;
  /** Телефоны клиента сделки — ТОЛЬКО нормализованные цифры (phoneKey) для поиска; в ответ не уходят (publicCard). */
  phones?: string[];
}

export type BigFreshKind = 'chat' | 'related' | 'control' | 'stage';
export interface BigFresh {
  /** По важности: сообщение в чате задачи, ответ в связанной, задача ждёт контроля, сменилась стадия сделки. */
  kinds: BigFreshKind[];
  /** Последнее сообщение в чате (кто) — для подсказки. */
  chatAuthor?: string | null;
  /** С какого момента считали (прошлое открытие). */
  since: string;
}

export interface BigTaskNote { text: string; author: string | null; at: string }

export interface BigColumnData {
  key: BigColumnKey;
  title: string;
  hint?: string;
  color: string;
  total: number;
  /** Сумма сделок колонки. */
  sum: number;
  cards: BigTaskCard[];
  /** Проекты, у которых ЕСТЬ стадия этой колонки (куда можно перетащить). */
  groupIds: number[];
}

/** Секции вкладки «Сегодня» — что делать прямо сейчас. */
/** Порядок (владелец 18.11, встреча 11.11): ждут контроля → почти продано (подтверждённая бронь, бронь, счёт) →
 *  новые → застряли → не продано на проверку → ответили по связанной. Свои колонки — `custom:<id>`. */
export type BigTodayKey = 'control' | 'almost_sold' | 'new' | 'stuck' | 'lost_check' | 'related_answered' | `custom:${string}`;
export interface BigTodaySection {
  key: BigTodayKey; title: string; hint: string; cards: BigTaskCard[];
  /** Всего подходящих (cards может быть урезан). */
  total: number;
  /** Сумма сделок секции. */
  sum: number;
  /** Своя колонка пользователя. */
  custom?: BigCustomColumn;
}

/** Фильтры доски (query GET /api/big-deals-kanban) — те же условия используют свои колонки и массовое закрытие. */
export interface BigFilters {
  groups?: number[];
  manager?: string | null;
  /** Товарные группы сделки — через «|» в query. */
  products?: string[];
  q?: string | null;
  /** Сумма сделки (или задачи), ₽. */
  sumMin?: number | null; sumMax?: number | null;
  /** Дата создания задачи YYYY-MM-DD, включительно. */
  createdFrom?: string | null; createdTo?: string | null;
  /** Статусы задачи. */
  states?: BigTaskState[];
  /** Колонки доски (для своих колонок и массового закрытия). */
  columns?: BigColumnKey[];
  /** Дней в колонке не меньше. */
  daysMin?: number | null;
  /** Не менялась (changedAt) дней не меньше — для разбора завалов. */
  idleDaysMin?: number | null;
  stuck?: boolean;
  /** Звонков после постановки не было. */
  noCalls?: boolean;
  /** Скрыть колонки «Не продано (проверка/проверено)» — кнопка «Ждёт контроля» (владелец 18.11: там тысячи старых отказов). Query nolost=1. */
  hideLost?: boolean;
  /** Только карточки, где есть новое для смотрящего (кнопка «Новое»). Query fresh=1. */
  fresh?: boolean;
  /** Только «Нераспределённые» — открытые задачи без менеджера (висят на постановщике-РОПе). Query unas=1. */
  unassigned?: boolean;
  /** Сделка: won | lost | open. */
  deal?: 'won' | 'lost' | 'open' | null;
  /** Клиент сделки по воронке (владелец 17.12, кнопки «ЧЛ»/«ЮЛ»): chl — воронки 0 и 2 (частные, повторные частные), ul — 1 и 3
   *  (юрлица, повторные юрлица; C1:/C3:). Сделка в другой воронке или без сделки — только без этого фильтра. Query client=chl|ul. */
  client?: 'chl' | 'ul' | null;
}
export type BigSort = 'default' | 'sum' | 'days' | 'created' | 'idle';

/** Своя колонка «Сегодня» (как в повторке): набор условий BigFilters, хранится в users.ui_prefs.bigDealsColumns (без миграции). */
export interface BigCustomColumn { id: string; name: string; filters: BigFilters; createdAt: string }

export interface BigBoardResponse {
  columns: BigColumnData[];
  today: BigTodaySection[];
  /** Фильтры: что есть в данных. */
  managers: BigPerson[];
  productGroups: string[];
  groups: { id: number; short: string; name: string }[];
  /** Может ли пользователь двигать/переназначать (РОП/директор/админ), а не только смотреть свои. */
  canManage: boolean;
  me: string | null;
  generatedAt: string;
  /** Данные из кэша старше 3 мин (идёт фоновое обновление). */
  stale: boolean;
  /** Свои колонки пользователя (для редактирования). */
  customColumns: BigCustomColumn[];
}

/** Аналитика по менеджерам (встреча 11.11: «сколько больших задач, продано, проебано, конверсия — подсветить низкую»).
 *  GET /api/big-deals-kanban/analytics?<те же фильтры>&from=YYYY-MM-DD&to=YYYY-MM-DD (по дате создания задачи). */
export interface BigManagerStat {
  manager: BigPerson;
  tasks: number; open: number; sold: number; lost: number;
  /** sold / (sold + lost), null — закрытых нет. */
  conversion: number | null;
  soldSum: number; openSum: number;
  /** Среднее звонков после постановки на задачу. */
  callsPerTask: number | null;
}
/** Разрез аналитики (владелец 18.11): по исполнителю — кто хорошо выполняет, по постановщику — кто хорошо ставит задачи,
 *  по назначившему — кто сменил исполнителя на текущего (история задачи; без смены — постановщик). */
export type BigAnalyticsBy = 'responsible' | 'creator' | 'assigner';
/** Клик по числу в таблице аналитики (собрание 14.12): какие задачи стоят за «Задач / В работе / Продано / Не продано». */
export type BigDrillCat = 'tasks' | 'open' | 'sold' | 'lost';
export interface BigDrillRow {
  id: number; url: string; title: string; productGroup: string | null; client: string | null;
  responsible: string; groupShort: string; stageTitle: string; createdAt: string;
  amount: number; outcome: 'sold' | 'lost' | 'open';
  deal: { id: number; url: string; stageName: string; closed: 'won' | 'lost' | null } | null;
}
export interface BigAnalyticsResponse {
  from: string; to: string; by: BigAnalyticsBy; total: BigManagerStat; managers: BigManagerStat[]; avgConversion: number | null;
  /** ?drill=<id менеджера | all>&cat=… — задачи этой ячейки (сначала крупные). */
  drill?: BigDrillRow[];
  /** by=assigner: у скольких задач история ещё догружается в фоне (они пока не в таблице). */
  pending?: number;
  /** by=assigner: задач, где исполнителя назначили сменой (а не сразу при создании). */
  reassigned?: number;
}

/** Массовое закрытие (владелец 18.11). POST /api/big-deals-kanban/mass-close
 *  { taskIds: number[] } | { filters: BigFilters } + { dryRun?: boolean, comment?: string } →
 *  dryRun: { count, sample: BigTaskCard[] }; иначе { jobId } — опрос GET /api/big-deals-kanban/mass-close?job=<id> → BigMassCloseJob. */
export interface BigMassCloseJob { id: string; total: number; done: number; failed: number; errors: string[]; finished: boolean; startedAt: string }

/** GET /api/big-deals-kanban?group=74,81&manager=123&product=Газобетон&q=текст
 *  POST /api/big-deals-kanban/action — тело BigAction, ответ { ok: true, card?: BigTaskCard } | { error }. */
export type BigAction =
  | { type: 'move'; taskId: number; column: BigColumnKey }
  | { type: 'reassign'; taskId: number; responsibleId: string; comment?: string; deadline?: string }
  /** addAuditors — отмеченные «@» не-участники: добавить наблюдателями до сообщения (собрание 30.11). */
  | { type: 'comment'; taskId: number; text: string; attachments?: string[]; addAuditors?: string[] }
  /** Сообщение в чат СВЯЗАННОЙ задачи (логист, снабжение) по той же сделке — владелец 25.11: «везде возможность написать из канбана». */
  | { type: 'related_comment'; taskId: number; relatedTaskId: number; text: string }
  /** Правка СВОЕГО сообщения в чате задачи (жалоба 01.12): im.message.update токеном автора — от его имени. */
  // relatedTaskId — сообщение в чате связанной задачи той же сделки (лента RelatedChat), иначе — в чате самой задачи БЧ.
  | { type: 'edit_comment'; taskId: number; messageId: number; text: string; relatedTaskId?: number }
  /** «Ответ увидел, работаем дальше» (владелец 18.11): НЕ закрывает задачу — возвращает в работу с комментарием, срок по желанию. */
  | { type: 'accept'; taskId: number; comment?: string; deadline?: string }
  | { type: 'approve'; taskId: number; comment?: string }
  /** Наблюдатели/соисполнители (встреча: «подключаем РОПа в наблюдатели»). */
  | { type: 'participants'; taskId: number; auditors: string[]; accomplices?: string[] }
  | { type: 'return'; taskId: number; comment?: string; deadline?: string }
  | { type: 'complete'; taskId: number }
  /** Возобновить завершённую задачу (РОП 18.11): tasks.task.renew + обязательный новый срок, комментарий кто и до какого. */
  | { type: 'renew'; taskId: number; deadline: string; comment?: string }
  /** Поставить/перенести срок открытой задачи (tasks.task.update DEADLINE). */
  | { type: 'deadline'; taskId: number; deadline: string }
  /** Сменить стадию СДЕЛКИ задачи (Попов 07.12): crm.deal.update STAGE_ID токеном нажавшего, без вебхука (engine/dealStage.ts). */
  | { type: 'deal_stage'; taskId: number; stageId: string };

/** Выбор стадии сделки в окне задачи (GET …/task/{id}/stages → change). */
export interface BigDealStageOptions {
  dealId: number;
  /** STAGE_ID сделки сейчас. */
  current: string;
  /** Стадии воронки сделки по порядку; semantic won/lost — финальные, отсюда не выбираются. */
  stages: { id: string; name: string; color: string | null; semantic: 'won' | 'lost' | null }[];
  canChange: boolean;
  /** Почему нельзя (подсказка вместо списка). */
  reason: string | null;
}

/** Шаг истории стадий сделки (crm.stagehistory.list) — по нажатию на стадию в карточке задачи. */
export interface BigStageStep {
  at: string;
  stageId: string;
  name: string;
  color: string | null;
  /** 1 — создание сделки, 2 — смена стадии, 5 — перенос в другую воронку. */
  kind: 'created' | 'moved' | 'funnel';
  /** won / lost — финальная стадия. */
  semantic: 'won' | 'lost' | null;
}

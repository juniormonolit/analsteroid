// Канбан повторных продаж — сборка доски (спецификация: ai_docs/fresh_docs/REPEAT_KANBAN_SPEC.md).
//
// Карточка = заказчик. База — пер-менеджерские списки «Моих заказчиков»
// (fetchManagerCustomers, Redis 10 мин): покупки, шанс на повтор, звонки после
// отгрузки. Поверх — свежим запросом то, что должно двигаться сразу:
//   * последняя ПОВТОРНАЯ сделка заказчика (воронки 2/3) со стадией — решает колонку;
//   * звонки по ней (успешные/недозвоны) после начала окна;
//   * ручные контакты, задачи, решения по отказам, отметки «брак» (системная БД);
//   * тип клиента: карточка клиента, иначе поле Битрикса (clientTypes.ts).
import { hayOf, matchCard, parseQuery } from './searchMatch';
import { fetchSearchIndex, warmSearchKeys } from './searchIndex';
import { analyticsDb, systemDb } from '@/lib/db/clients';
import { CLIENT_KEY_SQL } from '@/features/customers/engine/clientKey';
import { fetchManagerCustomers, fetchCustomerSnapshot, fetchCustomersOfManagers, fetchCustomerMarks, type CustomerRow } from '@/features/customers/engine/customers';
import { getCachedClientNames, resolveClientNames, warmClientNames } from '@/lib/bitrix/clientNames';
import { fetchAliasMap, type AliasInfo, type MergeSource } from '@/features/customers/engine/merge';
import {
  COLUMNS, CLIENT_TYPE_NONE_RANK, CLIENT_TYPE_ORDER, LOST_STAGES, NEW_STAGES, REPEAT_FUNNEL_IDS, REPEAT_PROJECT_GROUP_ID, REVIEW_SINCE, shipBucket,
  STAGE_TO_COLUMN, TOUCHES, WEEK_DAYS, WINDOW_DAYS, WON_STAGES, type ColumnKey,
} from './config';
import { fetchTasksForDeals, isMineTask, type RepeatTask } from './tasks';
import { fetchNextActivities } from '@/features/big-deals-kanban/engine/enrich';
import type { BigNextActivity } from '@/features/big-deals-kanban/engine/types';
import { fetchClientTypesBulk } from './clientTypes';
import { fetchTailTable, tailPotential, type PotentialInfo } from './potential';
import { fetchHideRequests, type HideRequest } from './reviews';
import { fetchKanbanSettings } from './settings';
import { fetchOrphanDealClients, fetchStrayTaskDeals, fetchWrongFunnelDeals, type WrongFunnelDeal } from './dealFixes';
import { fetchQueuedByClient } from './queueRead';
import { fetchRecentReassigns, type Reassign } from './reassigns';
import { fetchTaskClientKeys } from './taskOwners';
import { pickTaskOwnerRows } from './taskOwnersShared';
import { fetchCurrentManagers } from './currentManagers';
import { notWorkingCheck } from './orphans';
import { isOrphanCard } from './orphansShared';
import { getEmployeeDirectory } from '@/lib/org/employeeDirectory';
import { fetchShippedGroups, fetchShippedSums, resolvePeriod } from './shippedGroups';
import { fetchCustomerTags } from './tags';
import { AI_CANDIDATE_MIN, fetchAiMarks, fetchTranscribedCounts, type AiMark } from './aiMarks';
import { fetchPendingRequests, type AiRequest } from '@/features/ai-analysis/engine/requests';
import { fetchDismissedByRef, potentialGroups, type PotentialGroup } from './potentialGroups';
import { fetchCrossSellMatrix, fetchCrossSellPriorities } from '@/features/customers/engine/crossSell';
import { fetchRequestedGroups } from '@/features/ai-analysis/engine/links';
import { NO_TAG, type TagDef } from './tagColors';
import type { BrakCandidate, BrakPreview, BrakRuleCore } from './autoBrakTypes';
import { alertOf, hypothesisMetric, matchCustom, recordMembers, type CustomAlert, type CustomColumn, type CustomFilters, type HypothesisMetric } from './customColumns';

const DAY_MS = 86_400_000;
/** Карточек в колонке за один ответ (остальные — счётчиком и «показать ещё»). */
export const COLUMN_PAGE = 40;
/** Пока общего снимка нет (самый первый запуск), столько менеджеров ещё грузим старым путём
 *  (~1,7 с на менеджера); больше — «данные готовятся», клиент повторит запрос. */
const FALLBACK_MANAGERS = 20;
const GOOD_CALL_SEC = 20;

export interface RepeatDealInfo {
  dealId: number;
  funnelId: number;
  stageId: string;
  stageName: string | null;
  amount: number | null;
  createdAt: string;
  lostAt: string | null;
  soldAt: string | null;
  deliveredAt: string | null;
  managerId: string | null;
  /** Головная товарная группа сделки — для «Свежих продаж» (13.11: карточка показывала отгрузку, а не продажу). */
  group?: string | null;
  /** В сделке открытая задача проекта — среди нескольких открытых сделок заказчика главная она (16.11). */
  hasTask?: boolean;
  /** «Дело на» (собрание 07.12, п. 9) — ближайшее открытое дело по сделке; только у видимых карточек с задачей
   *  (одним запросом при сборке ответа, nextActivityAtSql — как у больших и отчётов). */
  nextActivity?: BigNextActivity | null;
}

export interface CallInfo { at: string; sec: number; missed: boolean; inbound: boolean }

export interface ReviewInfo {
  decision: 'brak' | 'no_answer' | 'return';
  reason: string | null;
  comment: string | null;
  decidedBy: string;
  decidedAt: string;
}

export interface KanbanCard {
  /** Колонка карточки — для журнала действий («откуда взяли»). */
  column: ColumnKey;
  clientKey: string;
  clientType: 'contact' | 'company';
  clientId: number;
  name: string | null;
  managerId: string;
  managerName: string;
  /** Сделку в Битриксе ведёт уже другой (currentManagers.ts, 23.12): managerId — продавец, заморожен. Нет — тот же. */
  currentManager: { id: string; name: string } | null;
  purchases: number;
  sumDelivered: number;
  lastDeliveredAt: string | null;
  lastDeliveredGroup: string | null;
  /** Сделка последней отгрузки — дата на карточке кликабельна. */
  lastDeliveredDealId: number | null;
  repeatChance: number | null;
  expectedValue: number | null;
  /** Потенциал на 12 мес. — средний «хвост» таких же заказчиков (engine/potential.ts). */
  potential: number | null;
  /** Из чего сложился потенциал — для подсказки на карточке. */
  potentialInfo: PotentialInfo | null;
  /** Тип из карточки клиента (foreman/construction_org/...), null — не заполнен. */
  profileType: string | null;
  /** Текущая повторная сделка (в работе или на разборе). В пуле и браке — null. */
  deal: RepeatDealInfo | null;
  /** Пул/брак: последняя повторная сделка закрыта в отказ — справочно («последний отказ»). */
  lastLost: RepeatDealInfo | null;
  /** Окно 22 дня: начало, касания по неделям, закрыто ли уже. */
  /** Попытки связаться (правка владельца 20.10): попытка = ДЕНЬ, в который был исходящий
   *  звонок (в т.ч. недозвон), отвеченный входящий или ручная отметка контакта; считаются
   *  по порядку от взятия в работу, без недельной сетки. reached — дозвонились (звонок > 20 с
   *  или ручной контакт): дальше менеджер переводит сделку в стадию или закрывает в отказ. */
  attempts: { startAt: string; days: string[]; count: number; reached: boolean; daysSinceStart: number;
    /** Окно перезапущено возвратом на доработку (ТЗ 03.12, п. 7: «после каждого возвращения в работу обнуляем») —
     *  когда вернули и сколько попыток было до возврата (мелко на карточке: «до возврата: ●●● 3/3»). */
    returnedAt?: string; before?: { count: number; reached: boolean };
    /** Серия закрыта первым удачным дозвоном (собрание 07.12, п. 2: «чтобы они обнулялись после первого дозвона»):
     *  день дозвона; дальше попытки считаются заново (before — серия до дозвона, мелко: «до дозвона: ●●● 3/3»). */
    contactAt?: string } | null;
  /** Звонки по текущей повторной сделке после начала окна (свежие сверху, до 10). */
  calls: CallInfo[];
  missedCalls: number;
  task: RepeatTask | null;
  review: ReviewInfo | null;
  /** Брак: отметка no_call (причина/комментарий/кто). */
  brak: { reason: string | null; comment: string | null; by: string; at: string } | null;
  /** Скрыт из пула до даты (отметка snooze): комментарий обязателен. */
  hidden: { until: string; comment: string | null; by: string; at: string } | null;
  /** Срок «Скрыть»/«Отложить до…» вышел (≤ 60 дн. назад), заказчик снова в пуле: почему откладывали (владелец 26.10). */
  woke: { until: string; comment: string | null; by: string } | null;
  /** Отказ до трёх недель контакта — красная плашка на разборе. */
  lostEarly: boolean;
  sleeping: boolean;
  atRisk: boolean;
  /** Пул: окно открыто — последняя отгрузка ≤ 22 дн. назад, сделки нет (колонка «Срочно»). */
  freshDays: number | null;
  /** Чем кончилась последняя сделка (владелец 21.10: «в приоритете — у кого предыдущая
   *  успешная»): won — после последней отгрузки отказов не было; lost — повторная сделка
   *  после неё закрыта в отказ (на карточке это кнопка «Вернуть сделку»). */
  lastOutcome: 'won' | 'lost';
  /** Выход из дозвона (аудит 21.10): три попытки в разные дни без дозвона — на разбор РОПу. */
  dozvonFail: boolean;
  /** Менеджер предложил скрыть из пула — ждёт решения РОПа (миграция 234). */
  hideRequest: HideRequest | null;
  /** Открытая сделка в ПЕРВИЧНОЙ воронке у повторного заказчика — ошибка менеджера при создании
   *  (владелец 21.10: «кроме самой первой сделки все должны быть в повторной воронке»). */
  wrongFunnel: WrongFunnelDeal | null;
  /** «Брак», а повторная сделка в Битриксе осталась открытой (тестировщик 22.10: «отправляю сразу в
   *  брак, но не закрываю сделку — будет светиться?»): в канбане заказчик в «Браке», но сделка висит
   *  у менеджера — номер, чтобы её закрыли. */
  openDealInBrak: number | null;
  /** Отказник/брак сам позвонил после отказа — карточка в «Срочно» (22.10). */
  returned: { at: string; missed: boolean } | null;
  /** Склеенный заказчик (merge.ts): исходные карточки, кроме самой (пусто — не склеен). */
  members: { key: string; source: MergeSource; name: string | null }[];
  /** Теги (миграция 245): id видимых смотрящему тегов — базовые и его личные. */
  tags: number[];
  /** «Что можно предложить» — до 5 групп: запросы заказчика → приоритеты /cross-sell → майндкарта → статистика. */
  offer: PotentialGroup[];
  /** Последний разбор звонков (только РОПу): когда, свежий ли (≤ 14 дн.), сколько расшифрованных звонков после него. */
  ai: AiMark | null;
  /** Сумма отгрузок за выбранный период (фильтр/сортировка «Сумма отгрузок за период», 29.10). */
  periodShipSum?: number;
  /** Разбора нет — сколько у заказчика звонков с расшифровкой (только РОПу; «кандидат на разбор» — от AI_CANDIDATE_MIN). */
  aiCalls?: number;
  /** Менеджер запросил ИИ-разбор (миграция 257, 26.10), готового разбора новее запроса нет. Только РОПу. */
  aiRequest?: AiRequest | null;
  /** Заказчик в очереди задач (миграция 237): кому выдастся, кто поставил. */
  queued: { id: number; managerId: string; by: string | null; at: string } | null;
}

export interface KanbanColumn {
  key: ColumnKey; total: number;
  /** Сумма открытых сделок колонки. */
  sum: number;
  /** Сумма потенциала (12 мес.) заказчиков колонки. */
  potential: number;
  /** Итого под колонкой: средний «возраст» карточки, дн. (пул — с последней отгрузки, попытки —
   *  со взятия в работу, воронка — с создания сделки), без задачи / просрочено / спит. */
  avgAgeDays: number | null;
  noTask: number;
  overdue: number;
  sleeping: number;
  cards: KanbanCard[];
}

/** Показатели канбана для РОПа (снимок текущей доски). */
/** Состояние задачи заказчика для фильтра: none — открытой задачи нет (не ставили или приняли). */
export type TaskBucket = 'none' | 'unread' | 'work' | 'overdue' | 'control' | 'done';
export type BoardSort = 'default' | 'ltv' | 'potential' | 'fresh' | 'task' | 'ev' | 'tag' | 'psum';

export function taskBucketOf(c: Pick<KanbanCard, 'task'>, now = Date.now()): TaskBucket {
  const t = c.task;
  if (!t || t.state === 'deferred') return 'none';
  if (t.state === 'done') return 'done';
  if (t.state === 'control') return 'control';
  if (t.deadlineAt && new Date(t.deadlineAt).getTime() < now) return 'overdue';
  if (t.state === 'unread') return 'unread';
  return 'work';
}

export interface BoardKpi {
  pool: number; poolPotential: number;
  totalPotential: number;
  inWork: number; inWorkPotential: number;
  reached: number;
  funnel: number; funnelSum: number;
  tasksOverdue: number; tasksControl: number; noTaskInWork: number;
  review: number; reviewEarly: number;
  brak: number;
  hidden: number;
  /** «Срочно: окно открыто» — заказчики и их потенциал: деньги под риском (окно ≤ 22 дн.). */
  hot: number; hotPotential: number;
  /** Из них окно закрывается в ближайшие 3 дня. */
  hotClosing: number;
  /** Проработаны РОПом: в дозвоне/воронке/на разборе И есть задача проекта «Повторные продажи»
   *  (сделки роботов и менеджеров без задачи — не проработка, владелец 21.10). */
  workedByTask: number;
}

/** Режим «Сегодня» (аудит 21.10): одна лента того, что РОПу решить сегодня. */
export type TodayKey = 'control' | 'overdue' | 'hide_request' | 'wrong_funnel' | 'review' | 'closing' | 'ai_request' | 'fresh_sales';
export interface TodaySection {
  key: TodayKey | `custom:${number}`; title: string; hint: string; total: number; cards: KanbanCard[];
  /** Своя колонка (10.11, миграция 262): деньги в заголовке, тревога, метрика гипотезы. */
  custom?: {
    id: number; own: boolean; shared: boolean; example: boolean; ownerName: string | null; filters: CustomFilters; alert: CustomAlert | null;
    ltv: number; dealSum: number; alerts: Record<string, string>; alertCount: number; metric: HypothesisMetric | null;
  };
}

export interface RepeatBoard {
  generatedAt: string;
  /** Автобрак: по колонке — сколько скрыто (и предпросмотр, если просили); brakAll — все кандидаты (brakCollect). */
  brak?: Record<string, BrakPreview>;
  brakAll?: BrakCandidate[];
  /** Предпросмотр своей колонки (opts.previewColumn): сколько заказчиков подходит и их LTV. */
  preview?: { total: number; ltv: number };
  /** Склейка заказчиков включена (флаг customer_merge) — показывать «Объединить с…» РОПу. */
  mergeEnabled?: boolean;
  managers: { id: string; name: string }[];
  /** Отмеченные галочками менеджеры (пусто — все менеджеры зоны/отделов). */
  selectedManagers: string[];
  columns: KanbanColumn[];
  typeCounts: Record<string, number>;
  /** Пул: товарная группа ПОСЛЕДНЕЙ отгрузки («по наибольшему», head_group_name) → заказчиков. */
  poolGroupCounts: Record<string, number>;
  /** Режим «отгружали когда-либо за период»: группа → заказчиков на всей доске (до фильтра групп). */
  everGroupCounts?: Record<string, number>;
  /** Теги, видимые смотрящему (базовые + личные), и сколько заказчиков с каждым (до фильтра тегов). */
  tagDefs?: TagDef[];
  tagCounts?: Record<string, number>;
  /** «Что можно предложить»: группа → заказчиков на доске (до фильтра по ней). */
  offerCounts?: Record<string, number>;
  /** Разборы звонков: yes — есть без новых звонков, new — есть новые звонки, no — нет (до фильтра). */
  aiCounts?: Record<string, number>;
  /** Сколько заказчиков в каждом состоянии задачи (до фильтра по задачам). */
  taskCounts: Record<string, number>;
  kpi: BoardKpi | null;
  /** Период доски (собрание 10.12): months — сколько месяцев (null — все), shown — заказчиков на доске после периода
   *  (до остальных фильтров), total — всего заказчиков зоны. Показатели и счётчики — по shown. */
  horizon?: { months: number | null; shown: number; total: number };
  /** Битрикс-id смотрящего — менеджеру «Скрыть из пула» доступно по своим заказчикам. */
  viewerBitrixId?: string | null;
  /** Кнопка «Аналитика» — директорам и выше. */
  canSeeAnalytics?: boolean;
  /** Кнопка «Настройки» (норма задач, шаблоны сообщений) — только админам. */
  canManageSettings?: boolean;
  notice: string | null;
  /** Поиск ничего не нашёл (17.12): UI пишет «Ничего не нашлось по „…“»; horizon — доска ограничена периодом. */
  searchEmpty?: { horizon: boolean };
  /** Общий список заказчиков ещё считается (первый запуск) — клиент повторит запрос. */
  warming?: boolean;
  /** «Данные на ЧЧ:ММ»: когда посчитан общий список заказчиков (живые стадии/звонки/задачи — на сейчас). */
  dataAt?: string | null;
  canManage: boolean;
  /** Норма активных задач на менеджера (настройки) и текущая загрузка: менеджер → задач
   *  проекта «Повторные продажи» в работе (не сданных на проверку). */
  taskLimit?: number;
  /** «И сменить менеджера» при постановке задачи включено в настройках (БП «Сменить ответственного»). */
  reassignEnabled?: boolean;
  managerLoad?: Record<string, number>;
  /** Последняя сделка: успешная / проигранная — счётчики по пулу (фильтр «Последняя сделка»). */
  outcomeCounts?: Record<string, number>;
  /** Сколько заказчиков в каждой корзине «Количество отгрузок» (до этого фильтра). */
  shipCountCounts?: Record<string, number>;
  today?: TodaySection[];
}

interface RepeatDealRow {
  client_key: string; deal_id: number; funnel_id: number; stage_id: string; stage_name: string | null;
  amount: string | null; created_at: Date; lost_at: Date | null; sold_at: Date | null; delivered_at: Date | null; head_group_name?: string | null;
  current_manager_id: number | null;
  is_open: boolean;
  has_task?: boolean;
}

/** Последняя повторная сделка каждого заказчика (по created_at). Один проход по sa.deals,
 *  тот же порядок, что у атрибуции «Моих заказчиков». */
/** Сделка последней отгрузки каждого заказчика (любая воронка 0–3) — для ссылки с даты. */
async function fetchLastDeliveredDeals(keys: string[]): Promise<Map<string, number>> {
  if (!keys.length) return new Map();
  const res = await analyticsDb().query<{ client_key: string; deal_id: number }>(
    `SELECT DISTINCT ON (client_key) client_key, deal_id FROM (
       SELECT (${CLIENT_KEY_SQL}) AS client_key, d.deal_id, d.delivered_at
         FROM sa.deals d WHERE d.funnel_id IN (0,1,2,3) AND d.delivered_at IS NOT NULL
     ) t WHERE client_key = ANY($1::text[])
     ORDER BY client_key, delivered_at DESC, deal_id DESC`,
    [keys],
  );
  return new Map(res.rows.map(r => [r.client_key, Number(r.deal_id)]));
}

/**
 * Последняя повторная сделка каждого заказчика (по created_at).
 * Привязка — НЕ общей формулой client_key отчётов: та отбрасывает юр-сделки без компании
 * (funnel 3, company_id IS NULL), и у заказчика с такой ОТКРЫТОЙ сделкой доска писала «Нет
 * активной сделки» (живой случай 20.10: контакт 182561, сделка 260068 «Отправил счёт»).
 * Здесь, как в единой карточке клиента (контакт = все его сделки): сделка принадлежит И контакту,
 * И компании, если указаны оба (21.10, живой случай Хорев: первая покупка — юр-сделка без компании
 * → заказчик «контакт», следующие и открытая 112192 — на компанию → заказчик «компания»; карточка
 * клиента контакта видела сделку в работе, канбан писал «Нет активной сделки»). Обе карточки
 * заказчика теперь видят свою открытую повторную сделку. Ключи c<id>/x<id> — один и тот же контакт.
 */
async function fetchLatestRepeatDeals(keys: string[]): Promise<Map<string, RepeatDealInfo>> {
  if (!keys.length) return new Map();
  const refOf = (k: string) => (k.startsWith('k') ? k : `p${k.slice(1)}`);
  // Компании — и сделки её контактов (21.10, компания 20460: свежие проданные сделки заведены на
  // контакт 128037 без компании, канбан показывал «постоянника без сделок»). Контакты компании —
  // встречавшиеся в её сделках (обе стороны заполнены).
  const companyIds = [...new Set(keys.filter(k => k.startsWith('k')).map(k => Number(k.slice(1))))];
  const contactsOf = new Map<string, string[]>();
  if (companyIds.length) {
    const cr = await analyticsDb().query<{ company_id: string; contact_id: string }>(
      // Замер 10.12: join с unnest вместо `= ANY(массив)` — на десятках тысяч ключей ANY проверялся построчно.
      `SELECT DISTINCT d.company_id::text AS company_id, d.contact_id::text AS contact_id
         FROM unnest($1::bigint[]) AS k(id) JOIN sa.deals d ON d.company_id = k.id
        WHERE coalesce(d.contact_id, 0) <> 0 AND d.funnel_id IN (0, 1, 2, 3)`, [companyIds],
    ).catch(() => ({ rows: [] as { company_id: string; contact_id: string }[] }));
    for (const r of cr.rows) {
      const l = contactsOf.get(`k${r.company_id}`) ?? [];
      if (l.length < 20) l.push(`p${r.contact_id}`);
      contactsOf.set(`k${r.company_id}`, l);
    }
  }
  const refs = [...new Set([...keys.map(refOf), ...[...contactsOf.values()].flat()])];
  // Сделки, у которых синк потерял клиента, — клиент из Битрикса (dealFixes.ts, 21.10).
  const fix = await fetchOrphanDealClients().catch(() => new Map<number, { contactId: number | null; companyId: number | null }>());
  const fixIds = [...fix.keys()];
  // Замер на проде 10.12 (25 тыс. заказчиков): прежняя форма — LATERAL unnest по ВСЕМ сделкам воронок 2/3, фильтр по ключу
  // после развёртки и EXISTS в задачи на каждую сделку — шла 25–36 с (за год — 15–21 с). Теперь: сначала сделки ТОЛЬКО
  // нужных заказчиков (join ключей по company_id / contact_id), «есть открытая задача проекта» — одним join по задачам
  // группы, потом DISTINCT ON. Смысл тот же: сделка принадлежит и компании, и контакту; «сироты» — клиент из Битрикса.
  const res = await analyticsDb().query<RepeatDealRow>(
    `WITH refs AS (SELECT DISTINCT unnest($1::text[]) AS ref),
          -- id 0 — «клиента нет» (ключ c0/p0 бывает у сделок без контакта): как прежний coalesce(…, 0) <> 0 — такие не
          -- склеиваем со всеми сделками без клиента (сверка на проде 10.12: единственная лишняя пара была именно такой).
          comp AS (SELECT substr(ref, 2)::bigint AS id FROM refs WHERE ref ~ '^k[1-9][0-9]*$'),
          cont AS (SELECT substr(ref, 2)::bigint AS id FROM refs WHERE ref ~ '^p[1-9][0-9]*$'),
          fix AS (SELECT * FROM unnest($3::bigint[], $4::bigint[], $5::bigint[]) AS f(deal_id, contact_id, company_id)),
          cand AS (
            SELECT 'k'||d.company_id AS ref, d.deal_id FROM comp JOIN sa.deals d ON d.company_id = comp.id
             WHERE d.funnel_id = ANY($2::int[])
            UNION ALL
            SELECT 'p'||d.contact_id, d.deal_id FROM cont JOIN sa.deals d ON d.contact_id = cont.id
             WHERE d.funnel_id = ANY($2::int[])
            UNION ALL
            -- Сделки, у которых синк потерял клиента: клиент из Битрикса (только где своего нет — как coalesce раньше).
            SELECT x.ref, d.deal_id FROM fix f JOIN sa.deals d ON d.deal_id = f.deal_id
              CROSS JOIN LATERAL unnest(ARRAY[
                CASE WHEN coalesce(d.company_id, 0) = 0 AND coalesce(f.company_id, 0) <> 0 THEN 'k'||f.company_id END,
                CASE WHEN coalesce(d.contact_id, 0) = 0 AND coalesce(f.contact_id, 0) <> 0 THEN 'p'||f.contact_id END]) AS x(ref)
              JOIN refs ON refs.ref = x.ref
             WHERE d.funnel_id = ANY($2::int[])),
          open_tasks AS (SELECT DISTINCT deal_id FROM sa.bitrix_task_current
                          WHERE group_id = ${REPEAT_PROJECT_GROUP_ID} AND NOT is_deleted AND status IN (1, 2, 3, 4, 6) AND deal_id IS NOT NULL)
     SELECT DISTINCT ON (c.ref) c.ref AS client_key,
            d.deal_id, d.funnel_id, d.stage_id, s.name AS stage_name,
            d.amount, d.created_at, d.lost_at, d.sold_at, d.delivered_at, d.current_manager_id, d.head_group_name,
            -- Открытая (не отказ и не отгружена, в т.ч. «Продано») — важнее самой свежей (21.10, контакт 238334).
            coalesce(s.event_type NOT IN ('lost', 'shipped'), false) AS is_open,
            -- Открытых повторных несколько — главная та, где открытая задача проекта (16.11, «Хэдс», компания 42284).
            (t.deal_id IS NOT NULL) AS has_task
       FROM cand c JOIN sa.deals d ON d.deal_id = c.deal_id
       LEFT JOIN sa.stages s ON s.id = d.stage_id
       LEFT JOIN open_tasks t ON t.deal_id = d.deal_id
      ORDER BY c.ref, is_open DESC, has_task DESC, d.created_at DESC, d.deal_id DESC`,
    [refs, [...REPEAT_FUNNEL_IDS], fixIds, fixIds.map(id => fix.get(id)!.contactId), fixIds.map(id => fix.get(id)!.companyId)],
  );
  const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
  const openRef = new Set(res.rows.filter(r => r.is_open).map(r => r.client_key));
  const byRef = new Map(res.rows.map(r => [r.client_key, {
    dealId: Number(r.deal_id), funnelId: Number(r.funnel_id), stageId: r.stage_id, stageName: r.stage_name,
    amount: r.amount !== null ? Math.round(Number(r.amount)) : null,
    createdAt: iso(r.created_at)!, lostAt: iso(r.lost_at), soldAt: iso(r.sold_at), deliveredAt: iso(r.delivered_at),
    managerId: r.current_manager_id !== null ? String(r.current_manager_id) : null,
    group: r.head_group_name ?? null,
    hasTask: !!r.has_task,
  } as RepeatDealInfo]));
  const out = new Map<string, RepeatDealInfo>();
  for (const k of keys) {
    // Свои сделки + (для компании) сделки её контактов: открытая важнее, дальше — самая свежая.
    const cands = [refOf(k), ...(contactsOf.get(k) ?? [])].filter(r => byRef.has(r));
    cands.sort((a, b) => Number(openRef.has(b)) - Number(openRef.has(a))
      || Number(!!byRef.get(b)!.hasTask) - Number(!!byRef.get(a)!.hasTask)
      || byRef.get(b)!.createdAt.localeCompare(byRef.get(a)!.createdAt));
    if (cands[0]) out.set(k, byRef.get(cands[0])!);
  }
  return out;
}

/** Заказчики (ref k<компания>/p<контакт>) с «живой» повторной сделкой: открытой или заведённой/проигранной с cutIso —
 *  они остаются на доске при любой давности последней отгрузки (период доски не прячет работу в процессе). Один проход
 *  по повторным воронкам, без списка ключей. */
/** Сколько запрос доски ждёт медленное «необязательное» — Битрикс (типы клиентов, имена видимых карточек) и холодный
 *  общий счёт расшифровок, — прежде чем отдать кэш; недостающее доезжает фоном (замер 10.12: холодный старт РОПа 17–44 с). */
const BOARD_WAIT_MS = 2000;

/** Живые повторные — от зоны не зависят: кэш 2 мин и один запрос на всех (замер 10.12: 0,9–3 с на каждую сборку доски). */
const liveCache: { day: string; at: number; set: Set<string> | null; p: Promise<Set<string>> | null } = { day: '', at: 0, set: null, p: null };
async function fetchLiveRepeatRefs(cutIso: string): Promise<Set<string>> {
  const day = cutIso.slice(0, 10);
  if (liveCache.set && liveCache.day === day && Date.now() - liveCache.at < 120_000) return liveCache.set;
  if (liveCache.p && liveCache.day === day) return liveCache.p;
  liveCache.day = day;
  liveCache.p = loadLiveRepeatRefs(cutIso).then(set => { liveCache.set = set; liveCache.at = Date.now(); return set; }).finally(() => { liveCache.p = null; });
  return liveCache.p;
}

async function loadLiveRepeatRefs(cutIso: string): Promise<Set<string>> {
  const r = await analyticsDb().query<{ ref: string }>(
    `SELECT DISTINCT r.ref FROM sa.deals d LEFT JOIN sa.stages s ON s.id = d.stage_id
       CROSS JOIN LATERAL unnest(ARRAY[
         CASE WHEN coalesce(d.company_id, 0) <> 0 THEN 'k'||d.company_id END,
         CASE WHEN coalesce(d.contact_id, 0) <> 0 THEN 'p'||d.contact_id END]) AS r(ref)
      WHERE d.funnel_id = ANY($1::int[]) AND r.ref IS NOT NULL
        AND (coalesce(s.event_type NOT IN ('lost', 'shipped'), false) OR d.created_at >= $2::timestamptz OR d.lost_at >= $2::timestamptz)`,
    [[...REPEAT_FUNNEL_IDS], cutIso],
  );
  const out = new Set(r.rows.map(x => x.ref));
  // Сделки, у которых синк потерял клиента (dealFixes.ts): без них живая повторная сделка не удерживала заказчика на доске
  // «за год» — карточка со сданной задачей пропадала (22.12, сделки 286292 и 286299: последняя отгрузка 19.11.2025).
  const fix = await fetchOrphanDealClients().catch(() => new Map<number, { contactId: number | null; companyId: number | null }>());
  if (fix.size) {
    const live = await analyticsDb().query<{ deal_id: string }>(
      `SELECT d.deal_id::text AS deal_id FROM sa.deals d LEFT JOIN sa.stages s ON s.id = d.stage_id
        WHERE d.deal_id = ANY($3::bigint[]) AND d.funnel_id = ANY($1::int[]) AND coalesce(d.company_id, 0) = 0 AND coalesce(d.contact_id, 0) = 0
          AND (coalesce(s.event_type NOT IN ('lost', 'shipped'), false) OR d.created_at >= $2::timestamptz OR d.lost_at >= $2::timestamptz)`,
      [[...REPEAT_FUNNEL_IDS], cutIso, [...fix.keys()]]);
    for (const x of live.rows) {
      const c = fix.get(Number(x.deal_id));
      if (c?.companyId) out.add(`k${c.companyId}`);
      if (c?.contactId) out.add(`p${c.contactId}`);
    }
  }
  return out;
}

async function fetchDealCalls(dealIds: number[], sinceIso: string): Promise<Map<number, CallInfo[]>> {
  if (!dealIds.length) return new Map();
  const res = await analyticsDb().query<{ deal_id: number; called_at: Date; duration_seconds: number | null; result: string | null; direction: string | null }>(
    `SELECT deal_id, called_at, duration_seconds, result, direction FROM va.calls
      WHERE deal_id = ANY($1::bigint[]) AND called_at >= $2::timestamptz AND failed_at_stage IS NULL
      ORDER BY called_at DESC`,
    [dealIds, sinceIso],
  );
  const out = new Map<number, CallInfo[]>();
  for (const r of res.rows) {
    const sec = Number(r.duration_seconds ?? 0);
    const list = out.get(Number(r.deal_id)) ?? [];
    list.push({ at: new Date(r.called_at).toISOString(), sec, missed: r.result === 'missed' || sec === 0, inbound: r.direction === 'inbound' });
    out.set(Number(r.deal_id), list);
  }
  return out;
}

/** Ручные контакты (customer_contacts) — все, не только последний: окно считает недели. */
async function fetchManualContacts(keys: string[], sinceIso: string): Promise<Map<string, string[]>> {
  if (!keys.length) return new Map();
  try {
    const r = await systemDb().query<{ client_key: string; contacted_at: Date }>(
      `SELECT client_key, contacted_at FROM customer_contacts WHERE client_key = ANY($1::text[]) AND contacted_at >= $2::timestamptz`,
      [keys, sinceIso],
    );
    const out = new Map<string, string[]>();
    for (const x of r.rows) {
      const l = out.get(x.client_key) ?? [];
      l.push(new Date(x.contacted_at).toISOString());
      out.set(x.client_key, l);
    }
    return out;
  } catch { return new Map(); }
}

async function fetchReviews(dealIds: number[]): Promise<Map<number, ReviewInfo>> {
  if (!dealIds.length) return new Map();
  try {
    const r = await systemDb().query(`SELECT * FROM repeat_kanban_reviews WHERE deal_id = ANY($1::bigint[])`, [dealIds]);
    return new Map(r.rows.map(x => [Number(x.deal_id), {
      decision: x.decision, reason: x.reason, comment: x.comment, decidedBy: x.decided_by,
      decidedAt: new Date(x.decided_at).toISOString(),
    }]));
  } catch { return new Map(); } // до миграции 230 — без решений
}

/** Входящие звонки заказчиков за 30 дней (старше — уже не «вернулся сейчас») — самый свежий на заказчика (ref p<контакт> / k<компания>).
 *  «Отказник вернулся» (владелец 22.10): позвонил сам после брака или отказа — в «Срочно». */
async function fetchInboundCalls(refs: string[]): Promise<Map<string, { at: string; missed: boolean }>> {
  if (!refs.length) return new Map();
  const r = await analyticsDb().query<{ ref: string; called_at: Date; result: string | null }>(
    // Замер 10.12 (5–10 с): сначала входящие за 30 дней (их мало), потом ключи — join, а не `= ANY(массив)` построчно.
    `WITH c AS MATERIALIZED (
       SELECT contact_id, company_id, called_at, result FROM va.calls
        WHERE direction = 'inbound' AND called_at > now() - interval '30 days' AND failed_at_stage IS NULL),
     refs AS (SELECT DISTINCT unnest($1::text[]) AS ref)
     SELECT DISTINCT ON (r.ref) r.ref, c.called_at, c.result FROM c
       CROSS JOIN LATERAL unnest(ARRAY[
         CASE WHEN coalesce(c.contact_id, 0) <> 0 THEN 'p'||c.contact_id END,
         CASE WHEN coalesce(c.company_id, 0) <> 0 THEN 'k'||c.company_id END]) AS r(ref)
       JOIN refs ON refs.ref = r.ref
      ORDER BY r.ref, c.called_at DESC`, [refs],
  ).catch(e => { console.warn('[repeat-kanban] входящие звонки:', e instanceof Error ? e.message : e); return { rows: [] }; });
  return new Map(r.rows.map(x => [x.ref, { at: new Date(x.called_at).toISOString(), missed: x.result === 'missed' }]));
}

/** Загрузка менеджеров: задачи проекта «Повторные продажи» в работе (новая/ждёт/выполняется;
 *  сданные на проверку — уже не на менеджере). */
export async function fetchManagerLoad(managerIds: string[]): Promise<Record<string, number>> {
  if (!managerIds.length) return {};
  const r = await analyticsDb().query<{ mgr: string; n: string }>(
    `SELECT responsible_id::text AS mgr, count(*)::text AS n FROM sa.bitrix_task_current
      WHERE group_id = $2 AND NOT is_deleted AND status IN (1, 2, 3) AND responsible_id::text = ANY($1::text[])
      GROUP BY 1`, [managerIds, REPEAT_PROJECT_GROUP_ID],
  ).catch(() => ({ rows: [] as { mgr: string; n: string }[] }));
  return Object.fromEntries(r.rows.map(x => [x.mgr, Number(x.n)]));
}

/** Время последнего «На доработку» из канбана по каждой задаче (мс). Сбой журнала — без перезапуска окна. */
async function fetchLastReturns(taskIds: number[]): Promise<Map<number, number>> {
  if (!taskIds.length) return new Map();
  const r = await systemDb().query<{ task_id: string; at: Date }>(
    `SELECT task_id::text, max(ts) AS at FROM repeat_kanban_events WHERE event_type = 'task_returned' AND task_id = ANY($1::bigint[]) GROUP BY task_id`,
    [[...new Set(taskIds)]],
  ).catch(() => ({ rows: [] as { task_id: string; at: Date }[] }));
  return new Map(r.rows.map(x => [Number(x.task_id), new Date(x.at).getTime()]));
}

/** День по Москве (YYYY-MM-DD) — единица «попытки». */
const mskDay = (ms: number) => new Date(ms + 3 * 3600_000).toISOString().slice(0, 10);

/** Первый удачный дозвон с начала окна закрывает серию попыток (собрание 07.12, п. 2; «по умолчанию, можно поменять»:
 *  только первый в окне, следующие дозвоны серию не обнуляют). Новая серия — со следующего дня по Москве. */
function afterFirstContact(startMs: number, events: { ms: number; reached: boolean }[]): { contactMs: number; restartMs: number } | null {
  const first = events.filter(e => e.ms >= startMs && e.reached).sort((x, y) => x.ms - y.ms)[0];
  if (!first) return null;
  const restartMs = Date.parse(`${mskDay(first.ms)}T00:00:00+03:00`) + DAY_MS;
  return { contactMs: first.ms, restartMs };
}

/** Попытки по порядку: разные дни с событием контакта начиная со старта. */
function countAttempts(startMs: number, events: { ms: number; reached: boolean }[], now: number) {
  const days = new Set<string>();
  let reached = false;
  for (const e of events.filter(x => x.ms >= startMs).sort((x, y) => x.ms - y.ms)) {
    days.add(mskDay(e.ms));
    if (e.reached) reached = true;
  }
  const list = [...days].sort();
  return { days: list.slice(0, TOUCHES), count: list.length, reached, daysSinceStart: Math.max(0, Math.floor((now - startMs) / DAY_MS)) };
}

type Row = CustomerRow & { managerId: string; managerName: string };

function poolColumn(purchases: number, freshDays: number | null = null): ColumnKey {
  // Окно повторной продажи открыто (≤ 22 дн. с последней отгрузки) — отдельная колонка
  // «Срочно» (владелец 20.10), при любом числе покупок: окно открывается после каждой отгрузки.
  if (freshDays !== null) return 'pool_hot';
  if (purchases >= 5) return 'pool_5';
  if (purchases >= 2) return 'pool_2_4';
  return 'pool_1';
}

export async function buildRepeatBoard(opts: {
  managers: { id: string; name: string }[];
  selectedManagers: string[];
  typeFilter: string | null;
  /** Фильтр пула (владелец 20.10): только заказчики, чья ПОСЛЕДНЯЯ отгрузка — в этих группах
   *  («отгружали газобетон, а после ничего»). Колонки окна/воронки/разбора не трогает. */
  poolGroups?: string[];
  /** «Отгружали когда-либо за период» (владелец 22.10, правка №5): группы из poolGroups ищутся в
   *  ЛЮБОЙ отгрузке периода [from, to) и фильтр действует на всю доску, а не только на пул. */
  groupsEver?: { from: string; to: string } | null;
  /** Фильтр по задаче заказчика (владелец 20.10: «РОП разбирает задачи на канбане»). */
  taskFilter?: TaskBucket[];
  /** «Мои задачи» (10.11, Будковский): Битрикс-id смотрящего — только карточки, где он постановщик, соисполнитель
   *  или наблюдатель задачи. Действует и на доску, и на «Сегодня». */
  mineOf?: string | null;
  /** Пул: последняя сделка успешная / проигранная (владелец 21.10). */
  outcome?: 'won' | 'lost' | null;
  /** Количество отгрузок заказчика (владелец 29.10): корзины SHIP_BUCKETS, любая из выбранных; вся доска. */
  shipCounts?: string[];
  /** Сумма отгрузок за период (владелец 29.10): период [from, to) по МСК; min/max ₽ — фильтр (null — без границы).
   *  Задан — карточка получает periodShipSum; сортировка 'psum' — по ней. */
  shipSum?: { from: string; to: string; min: number | null; max: number | null } | null;
  /** Свои колонки «Сегодня» смотрящего (свои + общие). */
  customColumns?: CustomColumn[];
  /** Предпросмотр формы своей колонки: сколько подходит сейчас (доска не собирается целиком в ответ). */
  previewColumn?: { filters: CustomFilters } | null;
  /** Автобрак (миграция 265): правила смотрящего; с auto — кандидаты скрыты с доски, если не showAutoBrak. */
  brakRules?: (BrakRuleCore & { auto: boolean })[];
  showAutoBrak?: boolean;
  /** Предпросмотр окна правила (остаётся / уходит, деньги, первые 200 кандидатов с именами). */
  brakPreview?: BrakRuleCore | null;
  /** Полный список кандидатов правила — для «Применить» и ночного прогона (имена не нужны). */
  brakCollect?: BrakRuleCore | null;
  /** Поиск заказчика (владелец 21.10): имя/название (все слова), или число — id контакта/
   *  компании, номер сделки (текущей, отказной, последней отгрузки) или задачи. По всем колонкам. */
  search?: string | null;
  /** Пользователь (users.id) — его личные теги видны и ищутся. Нет — только базовые не грузим вовсе. */
  viewerUserId?: string | null;
  /** Фильтр «что можно предложить» (владелец 23.10): заказчики, у которых группа — в топ-5 потенциальных. */
  offerGroups?: string[];
  /** Значок разбора звонков на карточках (РОП): грузить ли разборы; фильтр yes — есть, new — есть и новые звонки, no — нет. */
  withAi?: boolean;
  aiFilter?: 'yes' | 'new' | 'no' | 'candidate' | 'requested' | null;
  /** Дата последней отгрузки, МСК, включительно (YYYY-MM-DD); нет отгрузок — не проходит. */
  shipFrom?: string | null;
  shipTo?: string | null;
  /** Фильтр по тегам: id тегов (любой из) и/или NO_TAG — «без тегов». */
  tags?: string[];
  /** Сортировка карточек во всех колонках: default — тип клиента → потенциал. */
  sort?: BoardSort;
  /** Сколько карточек отдать по каждой колонке (пагинация «показать ещё»). */
  limits?: Partial<Record<ColumnKey, number>>;
  canManage: boolean;
  /** Ночной снимок: имена и типы клиентов не нужны — не ходим в Битрикс. */
  skipNames?: boolean;
  /** Период доски (собрание 10.12): только заказчики с отгрузкой за последние N мес. (+ с живой повторной сделкой —
   *  см. HORIZONS в config.ts). null/не задано — все, как раньше (ночной снимок, автобрак, аналитика). */
  horizonMonths?: number | null;
  /** Добавить заказчиков чужих менеджеров, по которым у людей доски есть открытая задача (taskOwners.ts, 22.12). Только
   *  живая доска: ночной снимок, очередь и автобрак считают заказчика один раз — у его менеджера. */
  withTaskOwners?: boolean;
  /** Доска «Ничьих»: убрать карточки, чья задача (а без задачи — сам заказчик) уже у работающего (orphansShared.ts). */
  orphansOnly?: boolean;
}): Promise<RepeatBoard> {
  const now = Date.now();
  // Замер по этапам (собрание 10.12: «сначала замерь, что занимает время») — одна строка в app.log на сборку доски.
  const tm: [string, number][] = [];
  let tPrev = now;
  const lap = (label: string) => { const t = Date.now(); tm.push([label, t - tPrev]); tPrev = t; };
  const pick = new Set(opts.selectedManagers);
  const roster = pick.size ? opts.managers.filter(m => pick.has(m.id)) : opts.managers;
  const base = {
    generatedAt: new Date(now).toISOString(), managers: opts.managers, selectedManagers: opts.selectedManagers,
    typeCounts: {}, poolGroupCounts: {}, taskCounts: {}, kpi: null, canManage: opts.canManage,
  };
  const emptyCols = (): KanbanColumn[] => COLUMNS.map(c => ({ key: c.key, total: 0, sum: 0, potential: 0, avgAgeDays: null, noTask: 0, overdue: 0, sleeping: 0, cards: [] }));
  if (roster.length === 0) return { ...base, columns: emptyCols(), notice: 'В вашей зоне нет менеджеров.' };

  // 1. Заказчики менеджеров — срез общего снимка компании (companySnapshot.ts, 21.10: лимит
  // «150 менеджеров за раз» снят — вся компания читается так же быстро, как один менеджер).
  let rows: Row[] = [];
  let dataAt: string | null = null;
  // Смена менеджера из Монолитики — сразу, не дожидаясь пересчёта снимка (reassigns.ts, 27.10).
  const moves = await fetchRecentReassigns().catch(() => new Map<string, Reassign>());
  const rosterIds = new Set(roster.map(m => m.id));
  const fromIds = [...new Set([...moves.values()].filter(v => rosterIds.has(v.to) && !rosterIds.has(v.from)).map(v => Number(v.from)))];
  const snap = await fetchCustomersOfManagers([...roster.map(m => Number(m.id)), ...fromIds], roster.length > FALLBACK_MANAGERS ? 40_000 : 0);
  if (snap) {
    dataAt = new Date(snap.at).toISOString();
    const moveOf = (r: CustomerRow, owner: string) => {
      for (const k of r.memberKeys ?? [r.clientKey]) { const mv = moves.get(k); if (mv && mv.from === owner) return mv; }
      return null;
    };
    for (const m of roster) for (const r of snap.byMgr.get(Number(m.id)) ?? []) {
      const mv = moveOf(r, m.id);
      if (mv) continue; // уехал к новому менеджеру — его заберёт строка ниже (если новый в этой зоне)
      rows.push({ ...r, managerId: m.id, managerName: m.name });
    }
    const nameOf = new Map(roster.map(m => [m.id, m.name]));
    for (const [owner, list] of snap.byMgr) for (const r of list) {
      const mv = moveOf(r, String(owner));
      if (mv && nameOf.has(mv.to)) rows.push({ ...r, managerId: mv.to, managerName: nameOf.get(mv.to)! });
    }
  } else if (roster.length <= FALLBACK_MANAGERS) {
    // Снимка ещё нет — старый путь на менеджера, 4 параллельно (пул SA — 8 соединений).
    const CONCURRENCY = 4;
    for (let i = 0; i < roster.length; i += CONCURRENCY) {
      const lists = await Promise.all(roster.slice(i, i + CONCURRENCY).map(m => fetchManagerCustomers(Number(m.id))
        .then(list => list.map(r => ({ ...r, managerId: m.id, managerName: m.name })))));
      for (const l of lists) rows.push(...l);
    }
  } else {
    return { ...base, columns: emptyCols(), warming: true, notice: 'Список заказчиков компании готовится — меньше минуты, доска обновится сама.' };
  }
  if (snap && opts.withTaskOwners) {
    const [keysOfTasks, all] = await Promise.all([
      fetchTaskClientKeys([...rosterIds]).catch(e => { console.warn('[repeat-kanban] заказчики по исполнителю задачи:', e instanceof Error ? e.message : e); return new Set<string>(); }),
      fetchCustomerSnapshot(),
    ]);
    for (const { ownerId, row } of pickTaskOwnerRows(all ?? [], keysOfTasks, new Set(rows.map(r => r.clientKey)))) {
      rows.push({ ...row, managerId: String(ownerId), managerName: opts.managers.find(m => m.id === String(ownerId))?.name
        ?? row.managerHistory?.find(h => Number(h.managerId) === ownerId)?.name ?? `Менеджер #${ownerId}` });
    }
  }
  lap('rows');
  // Период доски: режем ДО всех запросов по заказчикам — иначе ускорения нет (собрание 10.12).
  const rowsAll = rows.length;
  if (opts.horizonMonths) {
    const cut = new Date(now);
    cut.setUTCMonth(cut.getUTCMonth() - opts.horizonMonths);
    const cutIso = cut.toISOString();
    const live = await fetchLiveRepeatRefs(cutIso).catch(e => { console.warn('[repeat-kanban] живые повторные сделки:', e instanceof Error ? e.message : e); return new Set<string>(); });
    const refOf = (k: string) => (k.startsWith('k') ? k : `p${k.slice(1)}`);
    rows = rows.filter(r => (r.lastDeliveredAt !== null && r.lastDeliveredAt >= cutIso) || (r.memberKeys ?? [r.clientKey]).some(k => live.has(refOf(k))));
    lap('horizon');
  }
  const horizon = { months: opts.horizonMonths ?? null, shown: rows.length, total: rowsAll };
  const keys = rows.map(r => r.clientKey);
  // Склейка заказчиков (merge.ts): отметки, сделки, звонки, очередь могли быть записаны на любой
  // исходный ключ человека — читаем по всем членам и сворачиваем к каноничному ключу строки.
  const primaryOf = new Map<string, string>();
  for (const r of rows) for (const k of r.memberKeys ?? [r.clientKey]) primaryOf.set(k, r.clientKey);
  const allKeys = [...primaryOf.keys()];
  const membersOf = (r: Row) => r.memberKeys ?? [r.clientKey];
  const fold = <V,>(m: Map<string, V>, better: (a: V, b: V) => boolean = () => false): Map<string, V> => {
    if (allKeys.length === keys.length) return m;
    const out = new Map<string, V>();
    // Сначала значения самого каноничного ключа (при равенстве побеждают они), потом членов.
    const own = (k: string) => Number(primaryOf.get(k) === k);
    for (const [k, v] of [...m].sort(([a], [b]) => own(b) - own(a))) {
      const p = primaryOf.get(k) ?? k;
      const cur = out.get(p);
      if (cur === undefined || better(v, cur)) out.set(p, v);
    }
    return out;
  };
  /** Открытая сделка в первичной воронке → колонка доски по типу её стадии. */
  const WRONG_FUNNEL_COLUMN: Record<string, ColumnKey> = { created: 'touch_0', called: 'st_called', reserved: 'st_reserved', confirmed: 'st_reserved' };
  const isOpen = (d: RepeatDealInfo) => !WON_STAGES.has(d.stageId) && !LOST_STAGES.has(d.stageId);
  const MARK_RANK: Record<string, number> = { no_call: 3, snooze: 2, wake: 1 };

  // Разборы звонков (только РОПу): запрос в system и счёт новых звонков (~1 с, кэш 3 мин) — параллельно с остальным.
  const aiMarksP = opts.withAi
    ? fetchAiMarks(new Map(rows.map(r => [r.clientKey, membersOf(r)]))).catch(() => new Map<string, AiMark>())
    : Promise.resolve(new Map<string, AiMark>());
  const aiReqP = opts.withAi
    ? fetchPendingRequests([...new Set(rows.flatMap(r => membersOf(r)).map(k => (k.startsWith('x') ? `c${k.slice(1)}` : k)))])
    : Promise.resolve(new Map<string, AiRequest>());
  const aiCallsP = opts.withAi ? fetchTranscribedCounts({ maxWaitMs: BOARD_WAIT_MS }).catch(() => new Map<string, number>()) : Promise.resolve(new Map<string, number>());
  // 2. Свежие данные поверх кэша.
  const refOfKey = (k: string) => (k.startsWith('k') ? k : `p${k.slice(1)}`);
  const [dealsRaw, marksRaw, profileTypesRaw, tailTable, lastDelivered, wrongFunnel, inbound] = await Promise.all([
    fetchLatestRepeatDeals(allKeys),
    fetchCustomerMarks(allKeys),
    // Ночной снимок типы клиентов не использует — не ходим за ними в Битрикс (20.10: первый
    // снимок завис на 214-м менеджере на запросе типов в Битрикс).
    opts.skipNames ? Promise.resolve(new Map<string, string>()) :
    fetchClientTypesBulk(allKeys, { maxWaitMs: BOARD_WAIT_MS }).catch(() => new Map<string, string>()),
    fetchTailTable().catch(() => ({ seg: {} })),
    // Сделка последней отгрузки — из строки снимка (v12); запрос — только для старых строк без неё.
    rows.some(r => r.lastDeliveredDealId === undefined) ? fetchLastDeliveredDeals(keys).catch(() => new Map<string, number>()) : Promise.resolve(new Map<string, number>()),
    fetchWrongFunnelDeals([...new Set(allKeys.map(k => (k.startsWith('k') ? k : `p${k.slice(1)}`)))]),
    fetchInboundCalls([...new Set(allKeys.map(refOfKey))]),
  ]);
  lap('deals');
  // Открытая сделка важнее закрытой, дальше — свежая; брак любого члена сильнее отсрочки.
  const deals = fold(dealsRaw, (a, b) => (isOpen(a) !== isOpen(b) ? isOpen(a) : !!a.hasTask !== !!b.hasTask ? !!a.hasTask : a.createdAt > b.createdAt));
  const marks = fold(marksRaw, (a, b) => (MARK_RANK[a.kind] ?? 0) > (MARK_RANK[b.kind] ?? 0)
    || (a.kind === b.kind && a.kind === 'snooze' && (a.snoozeUntil ?? '') > (b.snoozeUntil ?? '')));
  const profileTypes = fold(profileTypesRaw);
  const queuedMap = fold(opts.skipNames ? new Map() : await fetchQueuedByClient(allKeys).catch(() => new Map()));
  const windowFloor = new Date(now - (WINDOW_DAYS + 120) * DAY_MS).toISOString();
  const activeDealIds = [...deals.values()].filter(d => !WON_STAGES.has(d.stageId)).map(d => d.dealId);
  // Открытые задачи проекта на сделках, которые менеджер увёл из воронок повторных (dealFixes.ts: fetchStrayTaskDeals).
  const strayP = fetchStrayTaskDeals([...new Set(allKeys.map(refOfKey))]).then(async byRef => {
    const t = await fetchTasksForDeals([...new Set([...byRef.values()].flat())]).catch(() => new Map<number, RepeatTask>());
    const out = new Map<string, RepeatTask>();
    for (const [ref, ids] of byRef) {
      const open = ids.map(id => t.get(id)).filter((x): x is RepeatTask => !!x && x.state !== 'done' && x.state !== 'deferred')
        .sort((a, b) => (a.state === 'control' ? 0 : 1) - (b.state === 'control' ? 0 : 1) || b.createdAt.localeCompare(a.createdAt));
      if (open[0]) out.set(ref, open[0]);
    }
    return out;
  }).catch(() => new Map<string, RepeatTask>());
  const [calls, manual, reviews, tasks, hideReqs, settings, managerLoad] = await Promise.all([
    fetchDealCalls(activeDealIds, windowFloor),
    fetchManualContacts(allKeys, windowFloor).then(m => {
      if (allKeys.length === keys.length) return m;
      const out = new Map<string, string[]>();
      for (const [k, v] of m) { const p = primaryOf.get(k) ?? k; out.set(p, [...(out.get(p) ?? []), ...v]); }
      return out;
    }),
    // Решения РОПа: по отказам и по «выходу из дозвона» (открытые сделки) — по всем текущим.
    fetchReviews([...deals.values()].filter(d => !WON_STAGES.has(d.stageId)).map(d => d.dealId)),
    // Задачи проекта «Повторные продажи» (Битрикс, гр. 118) — по последней повторной сделке.
    fetchTasksForDeals([...deals.values()].map(d => d.dealId)),
    fetchHideRequests(allKeys).then(m => fold(m)),
    fetchKanbanSettings(),
    opts.skipNames ? Promise.resolve({} as Record<string, number>) : fetchManagerLoad(roster.map(m => m.id)),
  ]);
  lap('calls_tasks');
  const strayTasks = await strayP;
  // Последний возврат на доработку по задачам доски (журнал канбана, task_returned) — окно попыток начинается заново
  // (ТЗ 03.12, п. 7). Возврат руками в Битриксе не виден: в копии задач нет истории статусов.
  const returnedAt = await fetchLastReturns([...tasks.values(), ...strayTasks.values()].map(t => t.id));
  lap('stray');
  const aiMarks = await aiMarksP;
  const aiCallsByKey = await aiCallsP;
  const aiReqByRef = await aiReqP;
  const aiCounts: Record<string, number> = {};

  lap('ai_tags');
  const typeCounts: Record<string, number> = {};
  const poolGroupCounts: Record<string, number> = {};
  const outcomeCounts: Record<string, number> = {};
  const shipCountCounts: Record<string, number> = {};
  const shipPick = new Set(opts.shipCounts ?? []);

  // Поиск: имена — из кэша (без Битрикса; кэш на всю компанию докачивается прогревом ниже).
  const norm = (x: string) => x.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
  const q = opts.search ? norm(opts.search).slice(0, 80) : '';
  // «Что угодно» (владелец 17.12): каждое слово — где угодно в строке поиска карточки; номер — заказчик/сделка/задача;
  // цифры (≥ 5) в любом формате — ещё и телефон (searchMatch.ts). Тяжёлое — из снимка на всю компанию (searchIndex.ts).
  const pq = parseQuery(q);
  const qWords = pq?.words ?? [];
  const [searchNames, sIx] = pq
    ? await Promise.all([
      getCachedClientNames(allKeys).catch(() => new Map<string, string | null>()),
      fetchSearchIndex().catch(e => { console.warn('[repeat-search] снимок недоступен:', e instanceof Error ? e.message : e); return null; }),
    ])
    : [null, null];
  // Поиск по товарной группе (владелец 22.10: «нельзя ввести „газобетон“»): группы ВСЕХ отгрузок заказчика
  // за всю историю (shippedGroups, кэш 10 мин) — «газобетон» находит всех, кто его когда-либо брал.
  const { from: allFrom, to: allTo } = resolvePeriod('all', null, null);
  // Вся история отгрузок (кэш 10 мин) — для поиска и для «что можно предложить» (минус уже купленное).
  const [allShipped, offerPriorities, offerMatrix, dismissed, requested] = opts.skipNames
    ? [null, null, null, new Map<string, Set<string>>(), new Map<string, string[]>()]
    : await Promise.all([
      fetchShippedGroups(allFrom, allTo).catch(() => null),
      fetchCrossSellPriorities().catch(() => null),
      fetchCrossSellMatrix().catch(() => null),
      fetchDismissedByRef(),
      // «Просил сам» — из последнего разбора звонков за 90 дн., без последующей отгрузки (сессия ИИ-анализа, links.ts).
      fetchRequestedGroups({ cached: true }).catch(() => new Map<string, string[]>()),
    ]);
  lap('groups');
  const searchGroups = qWords.length ? allShipped : null;
  const offerPick = new Set(opts.offerGroups ?? []);
  const offerCounts: Record<string, number> = {};
  const CONTRACTOR_TYPES = new Set(['construction_org', 'own_needs_org']);
  // Источник склейки — для плашки «N карточек» (кэш 5 мин; флаг выключен — пустая карта).
  const aliasMap = allKeys.length === keys.length ? new Map<string, AliasInfo>() : await fetchAliasMap().catch(() => new Map<string, AliasInfo>());
  if (!opts.skipNames) { warmClientNames(keys); warmSearchKeys(keys); }
  const poolGroups = new Set(opts.poolGroups ?? []);
  const shipped = opts.groupsEver ? await fetchShippedGroups(opts.groupsEver.from, opts.groupsEver.to) : null;
  const shipSums = opts.shipSum ? await fetchShippedSums(opts.shipSum.from, opts.shipSum.to).catch(() => null) : null;
  const everGroupCounts: Record<string, number> = {};
  // Теги: по всем исходным ключам склейки, свёрнуты к каноничному (объединение).
  const tagData = opts.viewerUserId ? await fetchCustomerTags(allKeys, opts.viewerUserId) : null;
  lap('tags');
  const tagsOf = (r: Row) => [...new Set(membersOf(r).flatMap(k => tagData?.byKey.get(k) ?? []))];
  const tagName = new Map((tagData?.defs ?? []).map(d => [d.id, d.name]));
  const tagRank = new Map((tagData?.defs ?? []).map((d, i) => [d.id, i]));
  const tagPick = new Set(opts.tags ?? []);
  const tagCounts: Record<string, number> = {};
  const buckets = new Map<ColumnKey, KanbanCard[]>(COLUMNS.map(c => [c.key, []]));

  // Своя задача закрыта/нет — показываем открытую задачу проекта со сделки, уведённой в другую воронку (её надо принять).
  const taskOf = (r: Row): RepeatTask | null => {
    const deal = deals.get(r.clientKey);
    const ownTask = deal ? tasks.get(deal.dealId) ?? null : null;
    return ownTask && ownTask.state !== 'done' && ownTask.state !== 'deferred' ? ownTask
      : membersOf(r).map(k => strayTasks.get(refOfKey(k))).find(Boolean) ?? ownTask;
  };
  // Кто ведёт сейчас: последняя повторная сделка, а нет её — сделка последней отгрузки (currentManagers.ts).
  const ownDealOf = (r: Row): number | null => deals.get(r.clientKey)?.dealId ?? r.lastDeliveredDealId ?? lastDelivered.get(r.clientKey) ?? null;
  const curByDeal = opts.skipNames ? new Map<number, string>()
    : await fetchCurrentManagers([...new Set(rows.map(ownDealOf).filter((x): x is number => !!x))])
      .catch(e => { console.warn('[repeat-kanban] действующие менеджеры:', e instanceof Error ? e.message : e); return new Map<number, string>(); });
  const curNames = curByDeal.size ? await getEmployeeDirectory().catch(() => null) : null;
  const currentOf = (r: Row): { id: string; name: string } | null => {
    const id = curByDeal.get(ownDealOf(r) ?? 0);
    return id && id !== r.managerId ? { id, name: curNames?.get(Number(id))?.name ?? opts.managers.find(m => m.id === id)?.name ?? `Менеджер #${id}` } : null;
  };
  if (opts.orphansOnly) {
    const refs = new Map(rows.map(r => {
      const t = taskOf(r);
      return [r, { managerId: r.managerId, currentManagerId: currentOf(r)?.id ?? null,
        openTaskOwnerId: t && t.state !== 'done' ? t.responsibleId : null }] as const;
    }));
    const gone = await notWorkingCheck([...refs.values()].flatMap(x => [x.managerId, x.currentManagerId, x.openTaskOwnerId]).filter((x): x is string => !!x));
    // Человека, выбранного в фильтре вручную («уходит», работающий), не прячем: его карточки просили показать.
    rows = rows.filter(r => isOrphanCard(refs.get(r)!, id => gone(id) || pick.has(id)));
    horizon.shown = rows.length;
    lap('orphans');
  }

  for (const r of rows) {
    const deal = deals.get(r.clientKey) ?? null;
    const mark = marks.get(r.clientKey);
    const task = taskOf(r);
    const profileType = profileTypes.get(r.clientKey) ?? null;
    const review = deal ? reviews.get(deal.dealId) ?? null : null;

    // Сделка «текущая», только если она после последней отгрузки (иначе это давняя
    // история — заказчик снова в пуле). Отгруженная повторка тоже уже история.
    const lastDelMs = r.lastDeliveredAt ? new Date(r.lastDeliveredAt).getTime() : 0;
    // Открытая (не отказ) повторная сделка — текущая всегда: её могли откатить из отказа
    // кнопкой «Вернуть сделку» (правило владельца 20.10), и создана она тогда раньше отгрузки.
    const current = deal && !WON_STAGES.has(deal.stageId)
      && (!LOST_STAGES.has(deal.stageId) || new Date(deal.createdAt).getTime() >= lastDelMs - 60_000)
      ? deal : null;

    // Окно: от последней отгрузки или от создания сделки (что позже); задача РОПа по
    // этой сделке переносит старт на момент постановки (решение владельца 20.10).
    let windowStartMs: number | null = null;
    if (current) {
      windowStartMs = Math.max(lastDelMs, new Date(current.createdAt).getTime());
      if (task && task.dealId === current.dealId) {
        windowStartMs = Math.max(windowStartMs, new Date(task.createdAt).getTime());
      }
    }
    // Без открытой повторной сделки заказчик — в ПУЛЕ всегда (владелец 20.10: «как это взят
    // в работу без сделки?»). «Взят в работу» = сделка создана/возвращена и задача поставлена.
    // Свежая первая отгрузка без сделки — в пуле с пометкой «пора брать» (freshDays).

    const dealCalls = current ? calls.get(current.dealId) ?? [] : [];
    let win: KanbanCard['attempts'] = null;
    let callsInWindow: CallInfo[] = [];
    if (windowStartMs !== null) {
      callsInWindow = dealCalls.filter(c => new Date(c.at).getTime() >= windowStartMs!);
      const events = [
        // Исходящий — попытка всегда (и недозвон); входящий — только отвеченный.
        ...callsInWindow.filter(c => !c.inbound || !c.missed)
          .map(c => ({ ms: new Date(c.at).getTime(), reached: !c.missed && c.sec > GOOD_CALL_SEC })),
        ...(manual.get(r.clientKey) ?? []).map(t => ({ ms: new Date(t).getTime(), reached: true })),
        // Без сделки (свежая первая отгрузка) звонков по сделке нет — берём успешные по клиенту.
        ...(current ? [] : r.goodCallsAfter.map(t => ({ ms: new Date(t).getTime(), reached: true }))),
      ];
      const ret = task && current && task.dealId === current.dealId ? returnedAt.get(task.id) ?? null : null;
      if (ret !== null && ret > windowStartMs) {
        const before = countAttempts(windowStartMs, events.filter(e => e.ms < ret), now);
        win = { startAt: new Date(ret).toISOString(), ...countAttempts(ret, events, now), returnedAt: new Date(ret).toISOString(), before: { count: before.count, reached: before.reached } };
        windowStartMs = ret;
        callsInWindow = callsInWindow.filter(c => new Date(c.at).getTime() >= ret);
      } else win = { startAt: new Date(windowStartMs).toISOString(), ...countAttempts(windowStartMs, events, now) };
      // Дозвонились — серия закрыта, недозвоны дальше считаются с нуля; автоперевод на разбор — по текущей серии.
      // Окно звонков и решения разбора (windowStartMs) не сдвигаем — меняется только счётчик попыток.
      const contact = afterFirstContact(new Date(win.startAt).getTime(), events);
      if (contact && contact.restartMs <= now) {
        const before = countAttempts(new Date(win.startAt).getTime(), events.filter(e => e.ms < contact.restartMs), now);
        win = { ...win, ...countAttempts(contact.restartMs, events, now), startAt: new Date(contact.restartMs).toISOString(),
          returnedAt: undefined, contactAt: new Date(contact.contactMs).toISOString(), before: { count: before.count, reached: true } };
      }
    }

    const hasOpenDeal = !!current && !LOST_STAGES.has(current.stageId);
    const freshDays = !hasOpenDeal && r.lastDeliveredAt && !r.hasOpenOrder && (now - lastDelMs) / DAY_MS <= WINDOW_DAYS
      ? Math.floor((now - lastDelMs) / DAY_MS) : null;
    // Колонка.
    let col: ColumnKey;
    let dozvonFail = false;
    // «Скрыть из пула» действует, пока срок не вышел и пока нет открытой сделки: взяли в
    // работу — заказчик в своей рабочей колонке, а не в «Скрытых».
    const todayMsk = new Date(now + 3 * 3600_000).toISOString().slice(0, 10);
    const hiddenNow = mark?.kind === 'snooze' && !!mark.snoozeUntil && mark.snoozeUntil >= todayMsk
      && !(current && !LOST_STAGES.has(current.stageId)) && !r.hasOpenOrder;
    // «Вернулся»: после брака или отказа заказчик сам позвонил (даже пропущенный) — в «Срочно».
    const refusedAt = mark?.kind === 'no_call' ? mark.createdAt
      : current && LOST_STAGES.has(current.stageId) ? current.lostAt ?? current.createdAt : null;
    const inb = membersOf(r).map(k => inbound.get(refOfKey(k))).filter(Boolean).sort((a, b) => b!.at.localeCompare(a!.at))[0];
    const returned = inb && refusedAt && new Date(inb.at).getTime() > new Date(refusedAt).getTime() ? inb : null;
    if (mark?.kind === 'no_call' && !returned) col = 'brak';
    else if (hiddenNow) col = 'hidden';
    else if (current && LOST_STAGES.has(current.stageId)) {
      const lostMs = current.lostAt ? new Date(current.lostAt).getTime() : new Date(current.createdAt).getTime();
      const onReview = lostMs >= new Date(REVIEW_SINCE).getTime() || task !== null;
      // Решение по ЭТОМУ отказу — принятое не раньше закрытия (решение «ещё попытки» по
      // дозвону той же сделки, принятое до отказа, разбор отказа не отменяет).
      const decidedLost = review && new Date(review.decidedAt).getTime() >= lostMs - 60_000;
      if (onReview && (!decidedLost || review!.decision === 'return')) col = 'review';
      else col = poolColumn(r.purchasesDelivered, freshDays);
    } else if (current && NEW_STAGES.has(current.stageId)) {
      col = (`touch_${Math.min(win?.count ?? 0, TOUCHES)}`) as ColumnKey;
      // Выход из дозвона: три попытки в разные дни, последний день прошёл — дозвона нет. РОП
      // решает на разборе: брак / ещё попытки («недозвон» — карточка остаётся в дозвоне) /
      // вернуть менеджеру. Решение действует, если принято после начала этого окна.
      const lastDay = win?.days[win.days.length - 1];
      const decided = review && windowStartMs !== null && new Date(review.decidedAt).getTime() >= windowStartMs;
      if (win && win.count >= TOUCHES && !win.reached && lastDay && lastDay < todayMsk
        && (!decided || review!.decision === 'return')) { col = 'review'; dozvonFail = true; }
    } else if (current && STAGE_TO_COLUMN.has(current.stageId)) {
      col = STAGE_TO_COLUMN.get(current.stageId)!;
    } else if (r.hasOpenOrder) col = 'st_sold';
    else col = poolColumn(r.purchasesDelivered, freshDays);

    if (returned && col.startsWith('pool')) col = 'pool_hot';
    // Сделка заказчика открыта, но в первичной воронке (19.11, тестер: «активно в работе сделка, а в монолитике
    // она в открытом окне»): заказчика уже ведут — не пул и не «Скрытые», а рабочая колонка по типу стадии.
    // Плашка «Сделка в … — не в повторной» остаётся: перенести в «Повторные» всё равно нужно.
    const wrongDeal = hasOpenDeal ? null : membersOf(r).map(k => wrongFunnel.get(refOfKey(k))).find(Boolean) ?? null;
    if (wrongDeal && (col.startsWith('pool') || col === 'hidden')) col = WRONG_FUNNEL_COLUMN[wrongDeal.eventType ?? ''] ?? 'touch_0';
    const inPool = col.startsWith('pool') || col === 'brak' || col === 'hidden';
    const typeKey = profileType ?? 'none';
    typeCounts[typeKey] = (typeCounts[typeKey] ?? 0) + 1;
    if (opts.typeFilter && opts.typeFilter !== typeKey) continue;
    const lastOutcome: 'won' | 'lost' = current && LOST_STAGES.has(current.stageId) ? 'lost' : 'won';
    const lastDelDealId = r.lastDeliveredDealId ?? lastDelivered.get(r.clientKey) ?? null;
    const cardTags = tagsOf(r);
    if (pq) {
      const mem = membersOf(r);
      // Строка поиска карточки: имя/название, теги (22.10), группы отгрузок (22.10), менеджер, РОП и отдел, задача (№,
      // название, отчёт менеджера) + из снимка: сделки и товары, тексты задач, адреса, ИНН, контакты компании (17.12).
      const hay = hayOf([
        ...mem.map(k => searchNames?.get(k)), ...cardTags.map(t => tagName.get(t)),
        ...mem.flatMap(k => searchGroups?.get(k) ?? []), r.lastDeliveredGroup,
        r.managerName, currentOf(r)?.name, sIx?.org.get(r.managerId),
        task ? `#${task.id} ${task.title}` : null, task ? sIx?.notes.get(task.id) : null,
        ...mem.map(k => sIx?.text.get(k)),
      ]);
      const ids = [...mem.map(k => Number(k.slice(1))), deal?.dealId, lastDelDealId, task?.id, ...mem.flatMap(k => sIx?.dealIds.get(k) ?? [])]
        .filter((x): x is number => typeof x === 'number' && x > 0);
      if (!matchCard(pq, { hay, ids, phones: mem.flatMap(k => sIx?.phones.get(k) ?? []) })) continue;
    }
    const offer = opts.skipNames ? [] : potentialGroups({
      recent: r.lastGroups?.length ? r.lastGroups : r.lastDeliveredGroup ? [r.lastDeliveredGroup] : [],
      taken: new Set([...membersOf(r).flatMap(k => allShipped?.get(k) ?? []), ...(r.lastGroups ?? [])]),
      dismissed: new Set(membersOf(r).flatMap(k => [...(dismissed.get(k.startsWith('x') ? `c${k.slice(1)}` : k) ?? [])])),
      contractor: CONTRACTOR_TYPES.has(profileType ?? ''),
      priorities: offerPriorities, matrix: offerMatrix,
      requests: [...new Set(membersOf(r).flatMap(k => requested.get(k.startsWith('x') ? `c${k.slice(1)}` : k) ?? []))],
    });
    for (const o of offer) offerCounts[o.group] = (offerCounts[o.group] ?? 0) + 1;
    if (offerPick.size && !offer.some(o => offerPick.has(o.group))) continue;
    const aiMark = aiMarks.get(r.clientKey) ?? null;
    if (opts.shipFrom || opts.shipTo) {
      const d = r.lastDeliveredAt ? new Date(new Date(r.lastDeliveredAt).getTime() + 3 * 3600_000).toISOString().slice(0, 10) : null;
      if (!d || (opts.shipFrom && d < opts.shipFrom) || (opts.shipTo && d > opts.shipTo)) continue;
    }
    let aiCalls: number | undefined;
    let aiRequest: AiRequest | null = null;
    if (opts.withAi) {
      const k = aiMark ? (aiMark.newCalls > 0 ? 'new' : 'yes') : 'no';
      aiCounts[k] = (aiCounts[k] ?? 0) + 1;
      // Кандидат на разбор: разбора нет, а звонков с расшифровкой много (склейка — сумма по исходным ключам).
      if (!aiMark) aiCalls = membersOf(r).reduce((n, m) => n + (aiCallsByKey.get(m) ?? 0), 0);
      const candidate = (aiCalls ?? 0) >= AI_CANDIDATE_MIN;
      if (candidate) aiCounts.candidate = (aiCounts.candidate ?? 0) + 1;
      // Запрос менеджера «Запросить разбор» — по любому исходному ключу заказчика.
      aiRequest = membersOf(r).map(m => aiReqByRef.get(m.startsWith('x') ? `c${m.slice(1)}` : m)).filter(Boolean).sort((a, b) => b!.at.localeCompare(a!.at))[0] ?? null;
      if (aiRequest) aiCounts.requested = (aiCounts.requested ?? 0) + 1;
      if (opts.aiFilter && !(opts.aiFilter === k || (opts.aiFilter === 'yes' && k === 'new') || (opts.aiFilter === 'candidate' && candidate) || (opts.aiFilter === 'requested' && !!aiRequest))) continue;
    }
    if (tagData) {
      for (const t of cardTags) tagCounts[t] = (tagCounts[t] ?? 0) + 1;
      if (!cardTags.length) tagCounts[NO_TAG] = (tagCounts[NO_TAG] ?? 0) + 1;
      if (tagPick.size && !(cardTags.some(t => tagPick.has(String(t))) || (!cardTags.length && tagPick.has(NO_TAG)))) continue;
    }
    {
      const b = shipBucket(r.purchasesDelivered);
      shipCountCounts[b] = (shipCountCounts[b] ?? 0) + 1;
      if (shipPick.size && !shipPick.has(b)) continue;
    }
    let periodShipSum: number | undefined;
    if (shipSums) {
      periodShipSum = membersOf(r).reduce((s, k) => s + (shipSums.get(k) ?? 0), 0);
      if (opts.shipSum!.min !== null && periodShipSum < opts.shipSum!.min) continue;
      if (opts.shipSum!.max !== null && periodShipSum > opts.shipSum!.max) continue;
    }
    if (shipped) {
      // Склеенный заказчик — группы всех его исходных карточек.
      const gs = new Set(membersOf(r).flatMap(k => shipped.get(k) ?? []));
      for (const g of gs) everGroupCounts[g] = (everGroupCounts[g] ?? 0) + 1;
      if (poolGroups.size && ![...gs].some(g => poolGroups.has(g))) continue;
    }
    if (col.startsWith('pool')) {
      const g = r.lastDeliveredGroup ?? 'Без группы';
      poolGroupCounts[g] = (poolGroupCounts[g] ?? 0) + 1;
      outcomeCounts[lastOutcome] = (outcomeCounts[lastOutcome] ?? 0) + 1;
      if (!shipped && poolGroups.size && !poolGroups.has(g)) continue;
      if (opts.outcome && opts.outcome !== lastOutcome) continue;
    }

    buckets.get(col)!.push({
      column: col,
      clientKey: r.clientKey, clientType: r.clientType, clientId: r.clientId, name: null,
      managerId: r.managerId, managerName: r.managerName, currentManager: currentOf(r), periodShipSum,
      purchases: r.purchasesDelivered, sumDelivered: r.sumDelivered,
      lastDeliveredAt: r.lastDeliveredAt, lastDeliveredGroup: r.lastDeliveredGroup,
      lastDeliveredDealId: lastDelDealId,
      repeatChance: r.repeatChance, expectedValue: r.expectedValue,
      ...(() => { const p = tailPotential(tailTable, r.purchasesDelivered, membersOf(r).some(k => k.startsWith('k') || k.startsWith('x'))); return { potential: p?.value ?? null, potentialInfo: p }; })(),
      profileType,
      // В пуле и браке отказная сделка — история, не «текущая»: иначе кнопка предлагала бы
      // задачу к закрытой сделке вместо новой сделки, а окно контактов висело бы зря.
      deal: inPool ? null : current,
      lastLost: inPool && current && LOST_STAGES.has(current.stageId) ? current : null,
      attempts: inPool ? null : win,
      calls: inPool ? [] : callsInWindow.slice(0, 10), missedCalls: inPool ? 0 : callsInWindow.filter(c => c.missed).length,
      task, review,
      brak: mark?.kind === 'no_call' ? { reason: mark.reason, comment: mark.comment, by: mark.createdBy, at: mark.createdAt } : null,
      hidden: hiddenNow && mark ? { until: mark.snoozeUntil!, comment: mark.comment, by: mark.createdBy, at: mark.createdAt } : null,
      woke: !hiddenNow && mark?.kind === 'snooze' && mark.snoozeUntil && mark.snoozeUntil < todayMsk && col.startsWith('pool')
        && (now - new Date(`${mark.snoozeUntil}T00:00:00+03:00`).getTime()) / DAY_MS <= 60
        ? { until: mark.snoozeUntil, comment: mark.comment, by: mark.createdBy } : null,
      // Закрыли в отказ, не дозвонившись и не сделав трёх попыток — нарушение правила.
      lostEarly: col === 'review' && !dozvonFail && !(win?.reached || win?.contactAt) && (win?.count ?? 0) < TOUCHES,
      sleeping: r.sleeping, atRisk: r.atRisk,
      freshDays,
      lastOutcome, dozvonFail,
      hideRequest: hideReqs.get(r.clientKey) ?? null,
      members: membersOf(r).filter(k => k !== r.clientKey).map(k => ({ key: k, source: aliasMap.get(k)?.source ?? 'auto_company', name: null })),
      openDealInBrak: col === 'brak' && hasOpenDeal && current ? current.dealId : null,
      returned: col === 'pool_hot' ? returned ?? null : null,
      ai: aiMark, aiCalls, aiRequest,
      offer,
      tags: [...cardTags].sort((a, b) => (tagRank.get(a) ?? 99) - (tagRank.get(b) ?? 99)),
      queued: (() => { const q = queuedMap.get(r.clientKey); return q ? { id: q.id, managerId: q.managerId, by: q.queuedByName, at: q.createdAt } : null; })(),
      // Только если в повторной воронке открытой сделки нет — иначе это история, не ошибка сейчас.
      wrongFunnel: wrongDeal,
    });
  }

  // Сортировка: тип клиента (прорабы сверху) → ожидаемые деньги. В колонках контактов
  // сначала то, где окно сгорает раньше; на разборе — свежие отказы сверху.
  const typeRank = (c: KanbanCard) => (c.profileType ? CLIENT_TYPE_ORDER[c.profileType] ?? CLIENT_TYPE_NONE_RANK : CLIENT_TYPE_NONE_RANK);
  const ev = (c: KanbanCard) => c.expectedValue ?? 0;
  // Пул: сначала те, у кого последняя сделка успешная (владелец 21.10).
  const lostRank = (c: KanbanCard) => (c.lastOutcome === 'lost' ? 1 : 0);
  const columns: KanbanColumn[] = [];
  // Показатели доски — до фильтра по задачам: фильтр «ждёт приёмки» не должен обнулять
  // «Потенциал пула» (у заказчиков пула задач нет). Снимок списков колонок.
  // Автобрак (265): кандидаты правил — до «Сегодня» и показателей; с авто и без «Показывать автобрак» — скрыты.
  const brakOut: Record<string, BrakPreview> = {};
  // Никогда не брак (13.11, «Сегодня»): уже в браке/скрытых и «Продано» — брак закрыл бы проданную сделку в отказ.
  const brakable = (c: KanbanCard) => c.column !== 'brak' && c.column !== 'hidden' && c.column !== 'st_sold';
  const brakIs = (rule: BrakRuleCore, c: KanbanCard) => { if (!brakable(c)) return false; const m = matchCustom(c, rule.filters, taskBucketOf(c, now)); return rule.mode === 'brak' ? m : !m; };
  const toCand = (c: KanbanCard): BrakCandidate => ({
    clientKey: c.clientKey, managerId: c.managerId, managerName: c.managerName, name: c.name, ltv: c.sumDelivered, potential: c.potential,
    dealId: c.deal?.dealId ?? null, dealOpen: !!c.deal && !LOST_STAGES.has(c.deal.stageId) && !WON_STAGES.has(c.deal.stageId),
  });
  let brakPreviewCards: KanbanCard[] = [];
  let brakAllOut: BrakCandidate[] | undefined;
  type RunRule = BrakRuleCore & { auto: boolean; preview?: boolean; collect?: boolean };
  const brakRulesAll = [...(opts.brakRules ?? []), ...(opts.brakPreview ? [{ ...opts.brakPreview, auto: false, preview: true }] : []), ...(opts.brakCollect ? [{ ...opts.brakCollect, auto: false, collect: true }] : [])] as RunRule[];
  /** Правило над списком колонки: сбор / предпросмотр / скрытие кандидатов (null — список не меняется). Колонки доски и «Сегодня». */
  const runBrakRule = (rule: RunRule, list: KanbanCard[]): KanbanCard[] | null => {
    const cand = list.filter(c => brakIs(rule, c));
    if (rule.collect) { brakAllOut = cand.map(toCand); return null; }
    if (rule.preview) {
      const keep = list.filter(c => !brakIs(rule, c));
      cand.sort((a, b) => b.sumDelivered - a.sumDelivered);
      brakPreviewCards = cand.slice(0, 200);
      brakOut[`preview:${rule.column}`] = {
        column: rule.column, keepN: keep.length, keepLtv: keep.reduce((s, c) => s + c.sumDelivered, 0),
        brakN: cand.length, brakLtv: cand.reduce((s, c) => s + c.sumDelivered, 0), brakPotential: cand.reduce((s, c) => s + (c.potential ?? 0), 0),
        candidates: [], hidden: 0,
        brakDealsOpen: cand.filter(c => toCand(c).dealOpen).length,
        brakTasksOpen: cand.filter(c => c.task && c.task.state !== 'done' && c.task.state !== 'deferred').length,
      };
      return null;
    }
    if (rule.auto && !opts.showAutoBrak && cand.length) {
      const drop = new Set(cand.map(c => c.clientKey));
      brakOut[rule.column] = { column: rule.column, keepN: list.length - cand.length, keepLtv: 0, brakN: cand.length, brakLtv: 0, brakPotential: 0, candidates: [], hidden: cand.length };
      return list.filter(c => !drop.has(c.clientKey));
    }
    return null;
  };
  // Колонки доски; правила «Сегодня» (`today:…`, `custom:…`) — ниже, при сборке секций.
  for (const rule of brakRulesAll) {
    const list = buckets.get(rule.column as ColumnKey);
    if (!list) continue;
    const next = runBrakRule(rule, list);
    if (next) buckets.set(rule.column as ColumnKey, next);
  }
  /** То же для секции «Сегодня» по полному (до среза) списку. */
  const brakToday = (key: string, list: KanbanCard[]): KanbanCard[] => {
    let out = list;
    for (const rule of brakRulesAll) if (rule.column === key) out = runBrakRule(rule, out) ?? out;
    return out;
  };
  if (opts.mineOf) {
    const me = opts.mineOf;
    for (const [k, list] of buckets) buckets.set(k, list.filter(c => isMineTask(c.task, me)));
  }
  const kpiBuckets = new Map([...buckets].map(([k, l]) => [k, [...l]]));
  // Фильтр по задачам — после сборки карточек (нужны статус и срок задачи).
  const taskCounts: Record<string, number> = {};
  const taskPick = new Set(opts.taskFilter ?? []);
  for (const [k, list] of buckets) {
    const kept: KanbanCard[] = [];
    for (const c of list) {
      const tb = taskBucketOf(c, now);
      taskCounts[tb] = (taskCounts[tb] ?? 0) + 1;
      if (!taskPick.size || taskPick.has(tb)) kept.push(c);
    }
    buckets.set(k, kept);
  }
  // «По задачам»: сверху то, что требует действия РОПа.
  const TASK_SORT: Record<TaskBucket, number> = { control: 0, overdue: 1, unread: 2, work: 3, none: 4, done: 5 };
  const sortMode = opts.sort ?? 'default';
  const deliveredMs = (c: KanbanCard) => (c.lastDeliveredAt ? new Date(c.lastDeliveredAt).getTime() : 0);
  for (const def of COLUMNS) {
    const list = buckets.get(def.key)!;
    if (def.group === 'touch') {
      const start = (c: KanbanCard) => (c.attempts ? new Date(c.attempts.startAt).getTime() : 0);
      list.sort((a, b) => start(a) - start(b) || typeRank(a) - typeRank(b) || ev(b) - ev(a));
    } else if (def.key === 'pool_hot') {
      // Срочно: сначала те, у кого окно закрывается раньше (больше дней с отгрузки).
      // «Вернулся сам» — первым: клиент ждёт звонка.
      list.sort((a, b) => Number(!!b.returned) - Number(!!a.returned) || lostRank(a) - lostRank(b) || (b.freshDays ?? 0) - (a.freshDays ?? 0) || typeRank(a) - typeRank(b) || ev(b) - ev(a));
    } else if (def.key === 'hidden') {
      list.sort((a, b) => (a.hidden?.until ?? '').localeCompare(b.hidden?.until ?? ''));
    } else if (def.key === 'review' || def.key === 'brak') {
      const at = (c: KanbanCard) => c.brak?.at ?? c.deal?.lostAt ?? '';
      list.sort((a, b) => at(b).localeCompare(at(a)));
    } else if (def.group === 'pool') {
      list.sort((a, b) => lostRank(a) - lostRank(b) || typeRank(a) - typeRank(b) || Number(a.sleeping) - Number(b.sleeping) || ev(b) - ev(a));
    } else {
      list.sort((a, b) => typeRank(a) - typeRank(b) || Number(a.sleeping) - Number(b.sleeping) || ev(b) - ev(a));
    }
    // Явная сортировка из фильтров перекрывает колоночную по умолчанию (правка владельца 20.10).
    if (sortMode === 'ltv') list.sort((a, b) => b.sumDelivered - a.sumDelivered);
    else if (sortMode === 'psum') list.sort((a, b) => (b.periodShipSum ?? 0) - (a.periodShipSum ?? 0) || b.sumDelivered - a.sumDelivered);
    else if (sortMode === 'potential') list.sort((a, b) => (b.potential ?? 0) - (a.potential ?? 0) || b.sumDelivered - a.sumDelivered);
    else if (sortMode === 'fresh') list.sort((a, b) => deliveredMs(b) - deliveredMs(a));
    // Ожидаемые деньги: шанс на повтор × ожидаемая сумма следующей покупки.
    else if (sortMode === 'ev') list.sort((a, b) => ev(b) - ev(a) || b.sumDelivered - a.sumDelivered);
    // По тегам: сначала с тегами — в порядке тегов (базовые, потом свои), внутри — по потенциалу.
    else if (sortMode === 'tag') {
      const first = (c: KanbanCard) => (c.tags.length ? tagRank.get(c.tags[0]) ?? 98 : 99);
      list.sort((a, b) => first(a) - first(b) || b.tags.length - a.tags.length || (b.potential ?? 0) - (a.potential ?? 0));
    }
    else if (sortMode === 'task') list.sort((a, b) => TASK_SORT[taskBucketOf(a, now)] - TASK_SORT[taskBucketOf(b, now)] || typeRank(a) - typeRank(b));
    const limit = Math.max(1, Math.min(opts.limits?.[def.key] ?? COLUMN_PAGE, 2000));
    const ageOf = (c: KanbanCard): number | null => {
      const iso = def.group === 'pool' ? c.lastDeliveredAt : def.group === 'touch' ? c.attempts?.startAt ?? null : c.deal?.createdAt ?? null;
      return iso ? (now - new Date(iso).getTime()) / DAY_MS : null;
    };
    const ages = list.map(ageOf).filter((x): x is number => x !== null);
    const openTask = (c: KanbanCard) => c.task && c.task.state !== 'done';
    columns.push({
      key: def.key, total: list.length,
      sum: list.reduce((s, c) => s + (c.deal?.amount ?? 0), 0),
      potential: list.reduce((s, c) => s + (c.potential ?? 0), 0),
      avgAgeDays: ages.length ? Math.round(ages.reduce((s, x) => s + x, 0) / ages.length) : null,
      noTask: def.group === 'touch' || def.group === 'stage' ? list.filter(c => !openTask(c)).length : 0,
      overdue: list.filter(c => openTask(c) && c.task!.state !== 'control' && c.task!.deadlineAt && new Date(c.task!.deadlineAt).getTime() < now).length,
      sleeping: def.group === 'pool' ? list.filter(c => c.sleeping).length : 0,
      cards: list.slice(0, limit),
    });
  }

  lap('loop');
  // «Сегодня» — из колонок до фильтра по задачам (как показатели): что РОПу решить сегодня.
  const TODAY_LIMIT = 60;
  let previewOut: { total: number; ltv: number } | undefined;
  const SOLD_STAGE_IDS = new Set(COLUMNS.find(c => c.key === 'st_sold')?.stages ?? []);
  const everyCard = [...kpiBuckets.values()].flat();
  const changed = (c: KanbanCard) => c.task?.changedAt ?? c.task?.createdAt ?? '';
  const todayDefs: { key: TodayKey; title: string; hint: string; pick: (c: KanbanCard) => boolean; order: (a: KanbanCard, b: KanbanCard) => number }[] = [
    { key: 'control', title: 'Ждут приёмки', hint: 'Менеджер сдал задачу — примите или верните в Битриксе', pick: c => c.task?.state === 'control', order: (a, b) => changed(a).localeCompare(changed(b)) },
    { key: 'overdue', title: 'Просрочены', hint: 'Срок задачи прошёл, менеджер не сдал', pick: c => taskBucketOf(c, now) === 'overdue', order: (a, b) => (a.task?.deadlineAt ?? '').localeCompare(b.task?.deadlineAt ?? '') },
    { key: 'hide_request', title: 'Предлагают скрыть', hint: 'Менеджер предложил скрыть заказчика из пула', pick: c => !!c.hideRequest, order: (a, b) => a.hideRequest!.at.localeCompare(b.hideRequest!.at) },
    ...(opts.withAi ? [{ key: 'ai_request' as const, title: 'Просят разбор', hint: 'Менеджер запросил ИИ-разбор звонков — разбора не было или есть новые разговоры', pick: (c: KanbanCard) => !!c.aiRequest, order: (a: KanbanCard, b: KanbanCard) => a.aiRequest!.at.localeCompare(b.aiRequest!.at) }] : []),
    { key: 'wrong_funnel', title: 'Не в той воронке', hint: 'Повторная сделка заведена в первичной воронке — перенесите в «Повторные» в Битриксе', pick: c => !!c.wrongFunnel, order: (a, b) => b.wrongFunnel!.createdAt.localeCompare(a.wrongFunnel!.createdAt) },
    { key: 'review', title: 'На разборе', hint: 'Отказы и три попытки без дозвона — решите: брак, ещё попытки или вернуть', pick: c => c.column === 'review', order: (a, b) => (b.deal?.lostAt ?? b.deal?.createdAt ?? '').localeCompare(a.deal?.lostAt ?? a.deal?.createdAt ?? '') },
    // Владелец 10.11: «Свежие продажи» — продано, не отгружено; РОП ставит задачу на следующую покупку «на горячую».
    // Только открытая повторная сделка в стадии «Продано»; самые свежие продажи сверху, без ограничения по сроку.
    { key: 'fresh_sales', title: 'Свежие продажи', hint: 'Продано, ещё не отгружено — поставьте задачу на следующую покупку, пока заказчик горячий',
      pick: c => c.column === 'st_sold' && !!c.deal && SOLD_STAGE_IDS.has(c.deal.stageId),
      order: (a, b) => (b.deal?.soldAt ?? b.deal?.createdAt ?? '').localeCompare(a.deal?.soldAt ?? a.deal?.createdAt ?? '') },
    { key: 'closing', title: 'Окно закрывается', hint: `Отгрузили ${WINDOW_DAYS - 3}+ дней назад, сделки нет — осталось 3 дня или меньше`, pick: c => c.column === 'pool_hot' && (c.freshDays ?? 0) >= WINDOW_DAYS - 3, order: (a, b) => lostRank(a) - lostRank(b) || (b.freshDays ?? 0) - (a.freshDays ?? 0) || ev(b) - ev(a) },
  ];
  const today: TodaySection[] = todayDefs.map(d => {
    const list = brakToday(`today:${d.key}`, everyCard.filter(d.pick).sort(d.order));
    return { key: d.key, title: d.title, hint: d.hint, total: list.length, cards: list.slice(0, TODAY_LIMIT) };
  });
  // Свои колонки (10.11): условия ∩ фильтры доски; тревожные сверху, дальше по LTV. Членство — для метрики гипотезы.
  if (opts.previewColumn) {
    const list = everyCard.filter(c => matchCustom(c, opts.previewColumn!.filters, taskBucketOf(c, now)));
    previewOut = { total: list.length, ltv: list.reduce((s, c) => s + c.sumDelivered, 0) };
  }
  // Метрика гипотезы — по запросу на колонку; разом, а не по очереди (замер 10.12: у РОПа свои колонки, у админа — нет).
  const metrics = await Promise.all((opts.customColumns ?? []).map(col => hypothesisMetric(col, everyCard)));
  lap('today');
  for (const [ci, col] of (opts.customColumns ?? []).entries()) {
    const list = brakToday(`custom:${col.id}`, everyCard.filter(c => matchCustom(c, col.filters, taskBucketOf(c, now))));
    const alerts: Record<string, string> = {};
    for (const c of list) { const a = alertOf(c, col.alert, taskBucketOf(c, now), now); if (a) alerts[c.clientKey] = a; }
    list.sort((a, b) => Number(!!alerts[b.clientKey]) - Number(!!alerts[a.clientKey]) || b.sumDelivered - a.sumDelivered);
    void recordMembers(col.id, list.map(c => c.clientKey));
    const dealSum = list.reduce((s, c) => s + (c.deal && !LOST_STAGES.has(c.deal.stageId) && !WON_STAGES.has(c.deal.stageId) ? c.deal.amount ?? 0 : 0), 0);
    today.push({
      key: `custom:${col.id}`, title: col.name, hint: col.example ? 'Колонка-пример: видят все, условия меняет РОП и выше' : col.own ? 'Своя колонка' : `Общая колонка · ${col.ownerName ?? 'РОП'}`, total: list.length, cards: list.slice(0, TODAY_LIMIT),
      custom: { id: col.id, own: col.own, shared: col.shared, example: col.example, ownerName: col.ownerName, filters: col.filters, alert: col.alert,
        ltv: list.reduce((s, c) => s + c.sumDelivered, 0), dealSum, alerts, alertCount: Object.keys(alerts).length,
        metric: metrics[ci] },
    });
  }

  // Имена: кэш для всех видимых, ленивый добор из Битрикса — только для видимых.
  if (!opts.skipNames) {
    const visible = [...columns.flatMap(c => c.cards), ...today.flatMap(t => t.cards), ...brakPreviewCards];
    const visibleKeys = [...new Set(visible.flatMap(x => [x.clientKey, ...x.members.map(m => m.key)]))];
    lap('custom');
    // Битрикс ждём не дольше BOARD_WAIT_MS (замер 10.12: у РОПа этап карточек — 25–30 с, имена шли из Битрикса синхронно,
    // в очереди с фоновым прогревом имён). Не успел — имена из кэша, добор доедет в кэш и появится со следующего обновления.
    const resolving = resolveClientNames(visibleKeys).catch(() => getCachedClientNames(visibleKeys));
    const names = await Promise.race([resolving, new Promise<null>(r => setTimeout(() => r(null), BOARD_WAIT_MS))])
      ?? await getCachedClientNames(visibleKeys).catch(() => new Map<string, string | null>());
    for (const card of visible) {
      card.name = names.get(card.clientKey) ?? null;
      for (const m of card.members) m.name = names.get(m.key) ?? null;
    }
  }

  lap('names');
  const allIn = (g: string) => COLUMNS.filter(d => d.group === g).flatMap(d => kpiBuckets.get(d.key)!);
  const openTask = (c: KanbanCard) => !!c.task && c.task.state !== 'done' && c.task.state !== 'deferred';
  const pot = (l: KanbanCard[]) => l.reduce((s, c) => s + (c.potential ?? 0), 0);
  const work = [...allIn('touch'), ...allIn('stage')];
  const kpi: BoardKpi = {
    pool: allIn('pool').length, poolPotential: pot(allIn('pool')),
    // Потенциал всей базы (кроме брака): не тает от работы — работа перекладывает его из пула в работу.
    totalPotential: pot([...allIn('pool'), ...allIn('touch'), ...allIn('stage'), ...allIn('review'), ...allIn('hidden')]),
    inWork: allIn('touch').length, inWorkPotential: pot(allIn('touch')),
    reached: allIn('touch').filter(c => c.attempts?.reached || c.attempts?.contactAt).length,
    funnel: allIn('stage').length, funnelSum: allIn('stage').reduce((s, c) => s + (c.deal?.amount ?? 0), 0),
    // По всем карточкам, как в «Сегодня»: сданная задача по сделке, ушедшей в пул, тоже ждёт приёмки.
    tasksOverdue: everyCard.filter(c => taskBucketOf(c, now) === 'overdue').length,
    tasksControl: everyCard.filter(c => c.task?.state === 'control').length,
    noTaskInWork: work.filter(c => !openTask(c)).length,
    review: kpiBuckets.get('review')!.length, reviewEarly: kpiBuckets.get('review')!.filter(c => c.lostEarly).length,
    brak: kpiBuckets.get('brak')!.length,
    hidden: kpiBuckets.get('hidden')!.length,
    hot: kpiBuckets.get('pool_hot')!.length, hotPotential: pot(kpiBuckets.get('pool_hot')!),
    hotClosing: kpiBuckets.get('pool_hot')!.filter(c => (c.freshDays ?? 0) >= WINDOW_DAYS - 3).length,
    workedByTask: [...work, ...allIn('review')].filter(c => !!c.task).length,
  };
  // «Дело на» для видимых карточек с задачей по их сделке — одним запросом (8 с потолок, сбой — без чипа).
  {
    const withTask = [...columns.flatMap(c => c.cards), ...today.flatMap(t => t.cards)].filter(c => c.task && c.deal && c.deal.dealId === c.task.dealId);
    const ids = [...new Set(withTask.map(c => c.deal!.dealId))];
    const na = ids.length ? await fetchNextActivities(ids).catch(() => null) : null;
    if (na) for (const c of withTask) c.deal = { ...c.deal!, nextActivity: na.get(c.deal!.dealId) ?? null };
  }
  lap('finish');
  if (!opts.skipNames && !opts.brakCollect && !opts.previewColumn && !opts.brakPreview) {
    console.info(`[repeat-kanban timing] total=${Date.now() - now}ms customers=${rows.length}/${rowsAll} horizon=${opts.horizonMonths ?? 'all'} `
      + tm.map(([l, ms]) => `${l}=${ms}`).join(' '));
  }
  const found = columns.reduce((s, c) => s + c.total, 0);
  // Поиск ничего не дал (17.12): коротко «Ничего не нашлось по „…“» + «Сбросить поиск» в UI; horizon — ищем только среди
  // заказчиков периода доски (давних найдёт «Все заказчики»).
  const searchEmpty = q && found === 0 ? { horizon: !!opts.horizonMonths } : undefined;
  const notice: string | null = null;
  return { ...base, horizon, columns, typeCounts, poolGroupCounts, everGroupCounts: shipped ? everGroupCounts : undefined, tagDefs: tagData?.defs, tagCounts: tagData ? tagCounts : undefined, aiCounts: opts.withAi ? aiCounts : undefined, offerCounts: opts.skipNames ? undefined : offerCounts, taskCounts, kpi, notice, searchEmpty, dataAt,
    taskLimit: settings.managerTaskLimit, reassignEnabled: settings.reassignEnabled, managerLoad, outcomeCounts, shipCountCounts, today, preview: previewOut,
    brak: (() => { for (const k of Object.keys(brakOut)) if (k.startsWith('preview:')) brakOut[k].candidates = brakPreviewCards.map(toCand); return Object.keys(brakOut).length ? brakOut : undefined; })(),
    brakAll: brakAllOut };
}

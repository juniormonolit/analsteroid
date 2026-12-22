// «Большой чек по газобетону» (задача владельца 14.12, схема v2 — 15.12): новая задача канбана БЧ с суммой ≥ порога и
// основной товарной группой «Газобетон» →
//   шаг 1: задача Задачника МЕНЕДЖЕРУ сделки «Укажите адрес объекта» (срок — N рабочих часов) + сообщение бота менеджеру;
//   шаг 2: менеджер закрыл её с адресом (не «Париж» — это самовывоз) → задача по сделке сотруднику отдела «Газобетон»
//          с адресом + сообщение бота ему. Просрочил — шаг 2 не наступает.
// Схема v1 (14.12, сразу задача отделу) работала до выкатки v2: её отметки (big_gasbeton_marks.scheme = 'v1') не трогаем.
// Здесь — только чистые функции (настройки, отбор, срок, тексты): без БД и Битрикса, их проверяет npm run test:big-gasbeton.
// Запуск — job.ts (фоновая задача bigGasbeton), склейка шагов — run.ts.
import { isWorkingDayJs } from '@/lib/metrics/productionCalendar';
import { isPickupAddress } from '@/lib/bitrix/addressUtils';

/** Настройки — tasker_settings 'big_gasbeton' (jsonb). Чего нет в БД — берём отсюда. Менять — UPDATE ключа, без переписывания кода. */
export interface GasbetonSettings {
  /** Выключатель всей функции (задача + сообщение). */
  enabled: boolean;
  /** Порог суммы задачи БЧ («Общая сумма» в описании задачи робота — та же, по которой задача попадает в БЧ), ₽. */
  minAmount: number;
  /** Основная товарная группа сделки (sa.deals.head_group_name), сравнение без регистра и ё/е. */
  productGroup: string;
  /** Bitrix ID исполнителя. null — ищем по фамилии executorName в оргструктуре. */
  executorId: string | null;
  /** Фамилия (или «Фамилия Имя») исполнителя — для поиска, если executorId не задан. */
  executorName: string;
  /** Постановщик (Bitrix ID). */
  creatorId: string;
  /** Наблюдатели (Bitrix ID). */
  auditorIds: string[];
  /** Срок — это время МСК сегодня; если уже позже — следующего рабочего дня. 'HH:MM'. */
  deadlineTime: string;
  /** Отсечка «только новые»: задачи БЧ, созданные раньше, не трогаем (задним числом ничего не создаём). ISO; null — ещё не включали. */
  since: string | null;
  /** Отсечка схемы v2 (задача менеджеру → после адреса задача отделу): задачи БЧ, созданные раньше, по v2 не идут. ISO; null — не включали. */
  v2Since: string | null;
  /** Срок задачи менеджеру — столько рабочих часов от постановки. */
  managerHours: number;
  /** Рабочий день для срока менеджеру, 'HH:MM' МСК (+ производственный календарь). */
  workFrom: string;
  workTo: string;
}

export const GASBETON_DEFAULTS: GasbetonSettings = {
  enabled: true,
  minAmount: 250_000,
  productGroup: 'Газобетон',
  executorId: null,
  executorName: 'Лемантович',
  creatorId: '1860', // Осипов
  auditorIds: ['1923'], // Коваленко
  deadlineTime: '17:50',
  since: null,
  v2Since: null,
  managerHours: 2,
  workFrom: '09:00',
  workTo: '18:00',
};

export const GASBETON_TITLE = 'Большой чек по газобетону — сопроводить сделку';
export const ADDRESS_TITLE = 'Укажите адрес объекта — нужен для объектной цены';

const idOf = (v: unknown): string | null => (v != null && /^\d+$/.test(String(v).trim()) ? String(v).trim() : null);

/** jsonb из tasker_settings → настройки с умолчаниями. Мусор в поле — умолчание, а не падение. */
export function parseGasbetonSettings(raw: unknown): GasbetonSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = GASBETON_DEFAULTS;
  const amount = Number(r.min_amount);
  const hm = (v: unknown, def: string) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : def);
  const time = hm(r.deadline_time, d.deadlineTime);
  const iso = (v: unknown) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null);
  const hours = Number(r.manager_hours);
  let workFrom = hm(r.work_from, d.workFrom), workTo = hm(r.work_to, d.workTo);
  if (workFrom >= workTo) { workFrom = d.workFrom; workTo = d.workTo; }
  const auditors = Array.isArray(r.auditor_ids) ? r.auditor_ids.map(idOf).filter((x): x is string => !!x) : d.auditorIds;
  return {
    enabled: r.enabled === undefined ? d.enabled : r.enabled === true,
    minAmount: Number.isFinite(amount) && amount > 0 ? amount : d.minAmount,
    productGroup: typeof r.product_group === 'string' && r.product_group.trim() ? r.product_group.trim() : d.productGroup,
    executorId: idOf(r.executor_id),
    executorName: typeof r.executor_name === 'string' && r.executor_name.trim() ? r.executor_name.trim() : d.executorName,
    creatorId: idOf(r.creator_id) ?? d.creatorId,
    auditorIds: auditors,
    deadlineTime: time,
    since: iso(r.since),
    v2Since: iso(r.v2_since),
    managerHours: Number.isFinite(hours) && hours > 0 && hours <= 72 ? hours : d.managerHours,
    workFrom, workTo,
  };
}

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();

export interface GasbetonCandidate {
  bigTaskId: number;
  dealId: number | null;
  createdAt: string;
  /** Сумма задачи БЧ (taskAmountOf), ₽; null — не разобрали. */
  amount: number | null;
  /** Основная товарная группа сделки; undefined — сделки ещё нет в sa.deals (не решаем, ждём). */
  headGroup: string | null | undefined;
}

export type GasbetonDecision = 'match' | 'skip' | 'wait';

/** Отбор: 'match' — ставим задачу; 'skip' — не наша; 'wait' — данных ещё нет (сделка не доехала до sa.deals).
 *  Отсечка — v2Since (схема v2 только для задач БЧ после её выкатки). */
export function decideGasbeton(c: GasbetonCandidate, s: GasbetonSettings): GasbetonDecision {
  if (!s.v2Since || Date.parse(c.createdAt) < Date.parse(s.v2Since)) return 'skip';
  if (!c.dealId) return 'skip';
  if (c.amount === null || c.amount < s.minAmount) return 'skip';
  if (c.headGroup === undefined) return 'wait';
  return c.headGroup !== null && norm(c.headGroup) === norm(s.productGroup) ? 'match' : 'skip';
}

const MSK = 3 * 3600_000;
const DAY = 86_400_000;

/** Рабочий ли день (МСК-дата 'YYYY-MM-DD') — производственный календарь РФ (lib/metrics/productionCalendar). */
export function isWorkingYmd(ymd: string): boolean {
  const [y, m, d] = ymd.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7;
  return isWorkingDayJs(y, m, d, dow);
}

/** Срок: сегодня в `time` МСК; если уже позже (или сегодня нерабочий) — ближайший следующий рабочий день в `time`. ISO. */
export function gasbetonDeadline(now: Date, time = GASBETON_DEFAULTS.deadlineTime, isWorking: (ymd: string) => boolean = isWorkingYmd): string {
  const [hh, mm] = time.split(':').map(Number);
  const at = (ymd: string) => new Date(Date.parse(`${ymd}T00:00:00Z`) - MSK + (hh * 60 + mm) * 60_000);
  const today = new Date(now.getTime() + MSK).toISOString().slice(0, 10);
  if (isWorking(today) && now.getTime() < at(today).getTime()) return at(today).toISOString();
  let day = Date.parse(`${today}T00:00:00Z`);
  for (let i = 0; i < 30; i++) {
    day += DAY;
    const ymd = new Date(day).toISOString().slice(0, 10);
    if (isWorking(ymd)) return at(ymd).toISOString();
  }
  return at(new Date(Date.parse(`${today}T00:00:00Z`) + DAY).toISOString().slice(0, 10)).toISOString();
}

/** Срок задачи менеджеру: start + `hours` рабочих часов (будни производственного календаря, окно workFrom–workTo МСК).
 *  Постановка вне окна — отсчёт с начала ближайшего рабочего окна. ISO. */
export function addWorkHours(start: Date, hours: number, workFrom = GASBETON_DEFAULTS.workFrom, workTo = GASBETON_DEFAULTS.workTo,
  isWorking: (ymd: string) => boolean = isWorkingYmd): string {
  const mins = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  const lo = mins(workFrom) * 60_000, hi = mins(workTo) * 60_000;
  let left = Math.max(0, hours) * 3600_000;
  let t = start.getTime() + MSK; // «наивное» МСК-время в мс
  for (let guard = 0; guard < 400; guard++) {
    const day = Math.floor(t / DAY) * DAY;
    const ymd = new Date(day).toISOString().slice(0, 10);
    if (isWorking(ymd) && t < day + hi) {
      const from = Math.max(t, day + lo);
      if (from + left <= day + hi) return new Date(from + left - MSK).toISOString();
      left -= day + hi - from;
    }
    t = day + DAY;
  }
  return new Date(t - MSK).toISOString();
}

/** Маркер задачи отделу «Газобетон»: детерминированный от id задачи БЧ — tasker_tasks.marker UNIQUE, второй вставки не будет. */
export const gasbetonMarker = (bigTaskId: number) => `TSK-bg${bigTaskId}`;
/** Маркер задачи менеджеру «Укажите адрес объекта» (v2). По префиксу Задачник узнаёт задачу с обязательным адресом. */
export const ADDRESS_MARKER_PREFIX = 'TSK-bga';
export const addressMarker = (bigTaskId: number) => `${ADDRESS_MARKER_PREFIX}${bigTaskId}`;
export const isAddressTaskMarker = (marker: string | null | undefined) => !!marker && marker.startsWith(ADDRESS_MARKER_PREFIX);
export const bigTaskIdOfAddressMarker = (marker: string) => (isAddressTaskMarker(marker) ? Number(marker.slice(ADDRESS_MARKER_PREFIX.length)) || null : null);

export const PICKUP_ADDRESS_ERROR = '«Париж» — это самовывоз, а не объект. Укажите настоящий адрес объекта, куда повезут газобетон';
/** Адрес объекта от менеджера: обязателен, похож на адрес, не самовывоз («Париж» — память address-paris-means-pickup). */
export function validateObjectAddress(raw: unknown): { ok: true; address: string } | { ok: false; error: string } {
  const a = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, 500) : '';
  if (!a) return { ok: false, error: 'Укажите адрес объекта — без него задачу не закрыть' };
  if (isPickupAddress(a)) return { ok: false, error: PICKUP_ADDRESS_ERROR };
  if (a.length < 6 || (a.match(/\p{L}/gu) ?? []).length < 3) return { ok: false, error: 'Это не похоже на адрес — напишите город, улицу и дом объекта' };
  return { ok: true, address: a };
}
/** Адрес из сделки — подставить в поле заранее; самовывоз («Париж») не подставляем. */
export const prefillAddress = (dealAddress: string | null | undefined) => {
  const a = (dealAddress ?? '').replace(/\s+/g, ' ').trim();
  return a && !isPickupAddress(a) ? a.slice(0, 500) : null;
};

/** Телефоны из текста — вон (сообщение в личку и задача: «телефонов клиента в тексте нет»). */
export function stripPhones(s: string): string {
  return s.replace(/(?:\+7|\b8)?[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}\b/g, '').replace(/\s{2,}/g, ' ').replace(/[\s,;:–-]+$/, '').trim();
}

export const money = (v: number | null) => (v === null ? '—' : `${Math.round(v).toLocaleString('ru-RU').replace(/ /g, ' ')} ₽`);

export interface GasbetonFacts {
  client: string | null;
  amount: number | null;
  manager: string | null;
  products: { name: string; quantity: string | null }[];
  dealId: number;
  dealTitle: string | null;
  dealUrl: string;
  bigTaskId: number;
  bigTaskUrl: string;
  /** Адрес объекта от менеджера (шаг 2). */
  address?: string | null;
}

const MAX_PRODUCTS = 15;

/** «Что сделать» — текст задачи Задачника (без BB-кодов: показывается и в Монолитике). */
export function gasbetonBody(f: GasbetonFacts): string {
  const goods = f.products.slice(0, MAX_PRODUCTS).map(p => `— ${p.name}${p.quantity ? ` × ${p.quantity}` : ''}`);
  if (f.products.length > MAX_PRODUCTS) goods.push(`…и ещё ${f.products.length - MAX_PRODUCTS}`);
  return [
    'Новый большой чек по газобетону — сопроводить сделку.',
    '',
    ...(f.address ? [`Адрес объекта (от менеджера): ${f.address}`] : []),
    `Клиент: ${f.client ? stripPhones(f.client) || '—' : '—'}`,
    `Сумма: ${money(f.amount)}`,
    `Менеджер: ${f.manager ?? '—'}`,
    ...(goods.length ? ['Товары:', ...goods] : []),
    '',
    `Сделка: ${f.dealUrl}`,
    `Задача БЧ: ${f.bigTaskUrl}`,
  ].join('\n');
}

/** Описание задачи в Битриксе (BB-коды). */
export function gasbetonDescription(f: GasbetonFacts, o: { appTaskUrl: string; marker: string }): string {
  const goods = f.products.slice(0, MAX_PRODUCTS).map(p => `${p.name}${p.quantity ? ` × ${p.quantity}` : ''}`);
  if (f.products.length > MAX_PRODUCTS) goods.push(`…и ещё ${f.products.length - MAX_PRODUCTS}`);
  return [
    `[B]Сделка:[/B] [URL=${f.dealUrl}]${f.dealTitle || `#${f.dealId}`}[/URL] (#${f.dealId})`,
    `[B]Задача БЧ:[/B] [URL=${f.bigTaskUrl}]#${f.bigTaskId}[/URL]`,
    ...(f.address ? [`[B]Адрес объекта:[/B] ${f.address}`] : []),
    `[B]Клиент:[/B] ${f.client ? stripPhones(f.client) || '—' : '—'}`,
    `[B]Сумма:[/B] ${money(f.amount)}`,
    `[B]Менеджер:[/B] ${f.manager ?? '—'}`,
    ...(goods.length ? ['[B]Товары:[/B]', ...goods] : []),
    '',
    'Новый большой чек по газобетону — сопроводить сделку. Сделали — «Завершить» с отчётом «Что сделано» (или «Сдать на проверку» в Задачнике).',
    `[URL=${o.appTaskUrl}]Открыть в Монолитике[/URL]`,
    `[COLOR=#999999]Задачник Монолитики · ${o.marker}[/COLOR]`,
  ].join('\n');
}

/** Личное сообщение бота «Аналитик» исполнителю. BB-коды — только B и URL (bitrix-bbcode-support). Без телефонов. */
export function gasbetonBotMessage(f: Pick<GasbetonFacts, 'client' | 'amount' | 'manager' | 'address'>, appTaskUrl: string): string {
  return [
    '[B]Новый большой чек по газобетону[/B]',
    ...(f.address ? [`Адрес объекта: ${f.address}`] : []),
    `Клиент: ${f.client ? stripPhones(f.client) || '—' : '—'}`,
    `Сумма: ${money(f.amount)}`,
    `Менеджер: ${f.manager ?? '—'}`,
    `[URL=${appTaskUrl}]Открыть задачу в Монолитике[/URL]`,
  ].join('\n');
}

// ── шаг 1: задача менеджеру «Укажите адрес объекта» ─────────────────────────

/** «Что сделать» задачи менеджеру (без BB-кодов). */
export function addressBody(f: GasbetonFacts, prefill: string | null): string {
  return [
    'Укажите адрес объекта по этой сделке — он нужен для объектной цены на газобетон.',
    'Закрыть задачу можно только с адресом: кнопка «Завершить» в Монолитике, поле «Адрес объекта». «Париж» — это самовывоз, не объект: нужен настоящий адрес, куда повезут материал.',
    ...(prefill ? [`В сделке сейчас: ${prefill} — проверьте и поправьте, если не тот.`] : []),
    '',
    `Клиент: ${f.client ? stripPhones(f.client) || '—' : '—'}`,
    `Сумма: ${money(f.amount)}`,
    `Сделка: ${f.dealUrl}`,
    `Задача БЧ: ${f.bigTaskUrl}`,
  ].join('\n');
}

export function addressDescription(f: GasbetonFacts, o: { appTaskUrl: string; marker: string; prefill: string | null }): string {
  return [
    `[B]Сделка:[/B] [URL=${f.dealUrl}]${f.dealTitle || `#${f.dealId}`}[/URL] (#${f.dealId})`,
    `[B]Задача БЧ:[/B] [URL=${f.bigTaskUrl}]#${f.bigTaskId}[/URL]`,
    `[B]Клиент:[/B] ${f.client ? stripPhones(f.client) || '—' : '—'}`,
    `[B]Сумма:[/B] ${money(f.amount)}`,
    '',
    'Укажите адрес объекта — он нужен для объектной цены на газобетон. Закрыть задачу может менеджер или его РОП, только в Монолитике и с адресом '
      + '(«Париж» — самовывоз, не объект). Закрытую здесь без адреса задачу Монолитика вернёт в работу.',
    ...(o.prefill ? [`В сделке сейчас: ${o.prefill}`] : []),
    `[URL=${o.appTaskUrl}]Указать адрес в Монолитике[/URL]`,
    `[COLOR=#999999]Задачник Монолитики · ${o.marker}[/COLOR]`,
  ].join('\n');
}

/** Сообщение бота менеджеру (B/URL, без телефонов). */
export function addressBotMessage(f: Pick<GasbetonFacts, 'client' | 'amount'>, appTaskUrl: string, deadlineIso: string): string {
  const dl = new Date(deadlineIso).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  return [
    '[B]Большой чек по газобетону — укажите адрес объекта[/B]',
    `Клиент: ${f.client ? stripPhones(f.client) || '—' : '—'}`,
    `Сумма: ${money(f.amount)}`,
    `Адрес нужен для объектной цены, срок — ${dl}.`,
    `[URL=${appTaskUrl}]Открыть задачу и указать адрес[/URL]`,
  ].join('\n');
}

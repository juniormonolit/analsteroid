// «Большой чек по газобетону» (задача владельца 14.12): новая задача канбана БЧ с суммой ≥ порога и основной товарной
// группой «Газобетон» → задача Задачника по сделке на сотрудника отдела «Газобетон» + сообщение бота «Аналитик».
// Здесь — только чистые функции (настройки, отбор, срок, тексты): без БД и Битрикса, их проверяет npm run test:big-gasbeton.
// Запуск — job.ts (фоновая задача bigGasbeton), склейка шагов — run.ts.
import { isWorkingDayJs } from '@/lib/metrics/productionCalendar';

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
};

export const GASBETON_TITLE = 'Большой чек по газобетону — сопроводить сделку';

const idOf = (v: unknown): string | null => (v != null && /^\d+$/.test(String(v).trim()) ? String(v).trim() : null);

/** jsonb из tasker_settings → настройки с умолчаниями. Мусор в поле — умолчание, а не падение. */
export function parseGasbetonSettings(raw: unknown): GasbetonSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = GASBETON_DEFAULTS;
  const amount = Number(r.min_amount);
  const time = typeof r.deadline_time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(r.deadline_time) ? r.deadline_time : d.deadlineTime;
  const auditors = Array.isArray(r.auditor_ids) ? r.auditor_ids.map(idOf).filter((x): x is string => !!x) : d.auditorIds;
  const since = typeof r.since === 'string' && Number.isFinite(Date.parse(r.since)) ? new Date(r.since).toISOString() : null;
  return {
    enabled: r.enabled === undefined ? d.enabled : r.enabled === true,
    minAmount: Number.isFinite(amount) && amount > 0 ? amount : d.minAmount,
    productGroup: typeof r.product_group === 'string' && r.product_group.trim() ? r.product_group.trim() : d.productGroup,
    executorId: idOf(r.executor_id),
    executorName: typeof r.executor_name === 'string' && r.executor_name.trim() ? r.executor_name.trim() : d.executorName,
    creatorId: idOf(r.creator_id) ?? d.creatorId,
    auditorIds: auditors,
    deadlineTime: time,
    since,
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

/** Отбор: 'match' — ставим задачу; 'skip' — не наша; 'wait' — данных ещё нет (сделка не доехала до sa.deals). */
export function decideGasbeton(c: GasbetonCandidate, s: GasbetonSettings): GasbetonDecision {
  if (!s.since || Date.parse(c.createdAt) < Date.parse(s.since)) return 'skip';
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

/** Маркер задачи Задачника: детерминированный от id задачи БЧ — tasker_tasks.marker UNIQUE, второй вставки не будет. */
export const gasbetonMarker = (bigTaskId: number) => `TSK-bg${bigTaskId}`;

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
}

const MAX_PRODUCTS = 15;

/** «Что сделать» — текст задачи Задачника (без BB-кодов: показывается и в Монолитике). */
export function gasbetonBody(f: GasbetonFacts): string {
  const goods = f.products.slice(0, MAX_PRODUCTS).map(p => `— ${p.name}${p.quantity ? ` × ${p.quantity}` : ''}`);
  if (f.products.length > MAX_PRODUCTS) goods.push(`…и ещё ${f.products.length - MAX_PRODUCTS}`);
  return [
    'Новый большой чек по газобетону — сопроводить сделку.',
    '',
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
export function gasbetonBotMessage(f: Pick<GasbetonFacts, 'client' | 'amount' | 'manager'>, appTaskUrl: string): string {
  return [
    '[B]Новый большой чек по газобетону[/B]',
    `Клиент: ${f.client ? stripPhones(f.client) || '—' : '—'}`,
    `Сумма: ${money(f.amount)}`,
    `Менеджер: ${f.manager ?? '—'}`,
    `[URL=${appTaskUrl}]Открыть задачу в Монолитике[/URL]`,
  ].join('\n');
}

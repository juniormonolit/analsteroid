// «Задача руководителю логистики» из окна задачи БЧ / повторки (собрание 17.12, Осипов и Коваленко): РОП ставит задачу
// логисту в Задачник прямо из карточки сделки, а не пишет в личку («поставил на Тимошенко 5 задач, он ответил на 3,
// про 2 я забыл»). ЧИСТЫЕ функции, общие для формы (клиент) и движка (engine/logistTask.ts): срок по умолчанию,
// разбор запроса, текст задачи. Тест — scripts/assert-logist-task.ts.
import { isWorkingDayJs } from '@/lib/metrics/productionCalendar';

/** Маркер задач логисту в tasker_tasks.marker: `TSK-lgs-<ключ формы>` (ключ — защита от двойного нажатия). */
export const LOGIST_TASK_MARKER_PREFIX = 'TSK-lgs';
export const isLogistTaskMarker = (marker: string | null | undefined) => !!marker?.startsWith(LOGIST_TASK_MARKER_PREFIX);

export type LogistTaskBoard = 'big' | 'repeat';
export type LogistTaskPayment = 'cash' | 'cashless';
export const PAYMENT_LABEL: Record<LogistTaskPayment, string> = { cash: 'Нал', cashless: 'Безнал' };

export interface LogistTaskItem {
  name: string;
  quantity: number | null;
  measure: string | null;
  ourPrice: number | null;
  /** необязательна — отправить можно без неё */
  competitorPrice: number | null;
}

/** POST /api/tasker/logist-task */
export interface LogistTaskRequest {
  board: LogistTaskBoard;
  /** задача БЧ / повторки, из окна которой ставят */
  sourceTaskId: number;
  dealId: number;
  logistBitrixId: string;
  /** «что сделать» — главное поле */
  comment: string;
  address: string | null;
  payment: LogistTaskPayment | null;
  items: LogistTaskItem[];
  /** YYYY-MM-DD — до конца этого дня (18:00 МСК) */
  deadline: string;
  /** ключ открытия формы: повтор с тем же ключом не создаёт вторую задачу */
  clientKey: string;
}

export interface LogistTaskResponse {
  /** id задачи в Задачнике */
  taskerTaskId: number;
  /** задача в Битриксе (null — Битрикс ещё не принял, Задачник повторит сам) */
  bitrixTaskId: number | null;
  /** повтор с тем же ключом — вернули уже поставленную */
  duplicate: boolean;
  logistName: string;
  /** Битрикс не принял сразу — текст ошибки (задача сохранена, повторим) */
  warning: string | null;
}

export class LogistTaskInputError extends Error {}

const DAY_MS = 86_400_000;
const ymdMsk = (t: number) => new Date(t).toLocaleString('sv-SE', { timeZone: 'Europe/Moscow' }).slice(0, 10);

/** Срок по умолчанию (владелец 17.12: «Да») — конец СЛЕДУЮЩЕГО рабочего дня по производственному календарю. */
export function nextWorkdayYmd(now: Date = new Date()): string {
  let t = now.getTime();
  for (let i = 0; i < 30; i++) {
    t += DAY_MS;
    const ymd = ymdMsk(t);
    const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7;
    if (isWorkingDayJs(y, m, d, dow)) return ymd;
  }
  return ymdMsk(now.getTime() + DAY_MS);
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

export function parseLogistTask(raw: unknown): LogistTaskRequest {
  const b = (raw ?? {}) as Record<string, unknown>;
  const board = b.board === 'big' || b.board === 'repeat' ? b.board : null;
  if (!board) throw new LogistTaskInputError('Не указано, из какой доски ставится задача');
  const sourceTaskId = Number(b.sourceTaskId), dealId = Number(b.dealId);
  if (!Number.isInteger(sourceTaskId) || sourceTaskId <= 0) throw new LogistTaskInputError('Не указана задача');
  if (!Number.isInteger(dealId) || dealId <= 0) throw new LogistTaskInputError('У задачи нет сделки — ставить нечего');
  const logistBitrixId = /^\d{1,10}$/.test(String(b.logistBitrixId ?? '')) ? String(b.logistBitrixId) : null;
  if (!logistBitrixId) throw new LogistTaskInputError('Выберите логиста');
  const comment = str(b.comment, 4000);
  if (!comment) throw new LogistTaskInputError('Напишите логисту, что сделать');
  const deadline = typeof b.deadline === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.deadline) ? b.deadline : null;
  if (!deadline) throw new LogistTaskInputError('Укажите срок');
  const clientKey = typeof b.clientKey === 'string' && /^[\w-]{8,64}$/.test(b.clientKey) ? b.clientKey : null;
  if (!clientKey) throw new LogistTaskInputError('Обновите окно и повторите');
  const items = (Array.isArray(b.items) ? b.items : []).slice(0, 100).map((x): LogistTaskItem | null => {
    const i = (x ?? {}) as Record<string, unknown>;
    const name = str(i.name, 300);
    return name ? { name, quantity: num(i.quantity), measure: str(i.measure, 20), ourPrice: num(i.ourPrice), competitorPrice: num(i.competitorPrice) } : null;
  }).filter((x): x is LogistTaskItem => !!x);
  const payment = b.payment === 'cash' || b.payment === 'cashless' ? b.payment : null;
  return { board, sourceTaskId, dealId, logistBitrixId, comment, address: str(b.address, 500), payment, items, deadline, clientKey };
}

/** BB-коды из пользовательского текста не должны ломать разметку задачи. */
export const bbSafe = (s: string) => s.replace(/\[(\/?)(table|tr|td|url|b|i|u|s|color|size|code|quote|list|user)\b/gi, '[ $1$2');
const money = (n: number) => `${Math.round(n).toLocaleString('ru-RU')} ₽`;
const qtyText = (i: LogistTaskItem) => (i.quantity == null ? '' : `${String(Math.round(i.quantity * 1000) / 1000)} ${i.measure?.trim() || 'шт'}`);

/** Строки позиций — в чате и описании таблицы Битрикса не всегда рисуются, поэтому строками. */
export function itemLines(items: readonly LogistTaskItem[]): string[] {
  return items.map(i => {
    const parts = [qtyText(i)];
    if (i.ourPrice != null) parts.push(`наша цена ${money(i.ourPrice)}`);
    if (i.ourPrice != null && i.quantity != null) parts.push(`сумма ${money(i.ourPrice * i.quantity)}`);
    if (i.competitorPrice != null) parts.push(`цена конкурента ${money(i.competitorPrice)}`);
    return `• ${bbSafe(i.name)}${parts.filter(Boolean).length ? ` — ${parts.filter(Boolean).join(', ')}` : ''}`;
  });
}

export interface LogistTaskTextCtx {
  dealTitle: string | null;
  client: string | null;
  dealUrl: string;
  /** задача БЧ / повторки в Битриксе */
  sourceUrl: string;
  /** карточка в Монолитике */
  appUrl: string;
  taskerUrl: string;
  marker: string;
}

/** «Что сделать» — первым сообщением в чат (как у задач по сделке) и в описании. */
export function logistTodo(r: Pick<LogistTaskRequest, 'comment' | 'address' | 'payment' | 'items'>): string {
  const L = [bbSafe(r.comment.trim())];
  if (r.items.length) L.push('', '[B]Позиции:[/B]', ...itemLines(r.items));
  if (r.address) L.push('', `[B]Адрес:[/B] ${bbSafe(r.address)}`);
  if (r.payment) L.push(`[B]Оплата:[/B] ${PAYMENT_LABEL[r.payment]}`);
  return L.join('\n');
}

/** Строка ссылок (владелец 17.12: «нет ссылки на задачу, на Монолитику, на сделку»): логист в новой задаче Битрикса
 *  первым видит чат, поэтому она — в конце первого сообщения чата и в начале описания. */
export function logistLinksLine(r: Pick<LogistTaskRequest, 'dealId' | 'sourceTaskId' | 'board'>, c: Pick<LogistTaskTextCtx, 'dealUrl' | 'sourceUrl' | 'appUrl' | 'taskerUrl'>): string {
  const src = r.board === 'big' ? 'Задача БЧ' : 'Задача повторки';
  return [
    `[URL=${c.dealUrl}]Сделка №${r.dealId}[/URL]`,
    `[URL=${c.sourceUrl}]${src} №${r.sourceTaskId}[/URL]`,
    `[URL=${c.appUrl}]Монолитика[/URL]`,
    `[URL=${c.taskerUrl}]Открыть в Задачнике[/URL]`,
  ].join(' · ');
}

/** Первое сообщение чата: «что сделать» + строка ссылок (body в Задачнике остаётся без ссылок — там свои). */
export function logistChatBody(r: LogistTaskRequest, c: LogistTaskTextCtx): string {
  return `${logistTodo(r)}\n\n[B]Ссылки:[/B] ${logistLinksLine(r, c)}`;
}

export function logistTaskDescription(r: LogistTaskRequest, c: LogistTaskTextCtx): string {
  return [
    `[B]Ссылки:[/B] ${logistLinksLine(r, c)}`,
    '',
    `[B]Сделка:[/B] [URL=${c.dealUrl}]${bbSafe(c.dealTitle || `#${r.dealId}`)}[/URL] (#${r.dealId})`,
    `[B]Клиент:[/B] ${bbSafe(c.client ?? '—')}`,
    '',
    '[B]Что сделать:[/B]',
    logistTodo(r),
    '',
    `[COLOR=#999999]Сделали — «Завершить»: задача уйдёт на проверку, закрывает её постановщик (или вернёт на доработку).[/COLOR]`,
    `[COLOR=#999999]Задачник Монолитики · ${c.marker}[/COLOR]`,
  ].join('\n');
}

export function logistTaskTitle(r: Pick<LogistTaskRequest, 'dealId' | 'items' | 'comment'>, client: string | null): string {
  const what = r.items[0]?.name ?? r.comment.split('\n')[0] ?? '';
  return `Логистика: сделка #${r.dealId}${client ? ` «${client.slice(0, 60)}»` : ''} — ${what.slice(0, 80)}`.slice(0, 250);
}

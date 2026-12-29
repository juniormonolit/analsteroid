// Автопостановка задач повторки (ТЗ 07.12, п. 10; владелец: «если у менеджера меньше 5 задач по повторке,
// создать автозадачу по самому сладкому пирожочку»; пилот — отдел Осипова). Здесь — чистые правила без БД
// (их проверяет scripts/assert-repeat-auto-issue.ts); сам прогон — autoIssue.ts, его зовёт джоб очереди.
//
// Порядок «самый сладкий» — тот же score, что у очереди РОПа (queueScore): окно 22 дня, потенциал,
// последняя сделка успешная, «вернулся сам», тип заказчика (прорабы/стройорги — «сладкие»). При равенстве —
// свежая последняя отгрузка (Осипов на записи: «начиная от последних»).
import type { KanbanCard } from './board';
import { WINDOW_DAYS } from './config';

/** Score позиции (гипотеза Fable 22.10, калибровать по «Результат: задача → отгрузка»). */
export function queueScore(c: KanbanCard | null, boost: number): number {
  if (!c) return -100;
  const left = c.freshDays !== null ? WINDOW_DAYS - c.freshDays : null;
  const fWindow = left === null ? 0 : left <= 2 ? 1 : left <= 5 ? 0.7 : left <= 10 ? 0.4 : 0.25;
  const pot = c.potential && c.potential > 0 ? Math.min(1, Math.log10(c.potential) / 7) : 0; // 10 млн ₽ ≈ 1
  const out = c.lastOutcome === 'won' ? 1 : 0.3;
  const ret = c.returned ? 1 : 0;
  const type = c.profileType === 'foreman' || c.profileType === 'construction_org' ? 1 : c.profileType ? 0.6 : 0.4;
  return Math.round((3 * fWindow + 2 * pot + 1 * out + 2.5 * ret + 1 * type + 1.5 * boost) * 1000) / 1000;
}

// ── Настройка отдела ──────────────────────────────────────────────────────────

/** Автопостановка одного отдела (отдел = РОП по оргструктуре, sa.org_resolved_hierarchy.rop_bitrix_user_id). */
export interface AutoIssueDept {
  /** Bitrix ID РОПа — он же постановщик автозадач. */
  ropId: string;
  enabled: boolean;
  /** Чем мерить занятость менеджера (собрание 23.12, Коваленко):
   *  'today' — сделками с делами на сегодня: перенесённая на январь–март задача место не занимает;
   *  'tasks' — активными задачами повторки, вместе с перенесёнными (правило 07.12, пилот отдела Осипова). */
  by: AutoIssueBy;
  /** by = 'tasks': держать у менеджера не меньше N активных задач повторки (статусы 1–3). */
  minTasks: number;
  /** by = 'today': ставить, пока сделок с делами на сегодня (и просроченными) меньше N. */
  minToday: number;
  /** Не больше M новых задач менеджеру в день — общий счётчик с очередью РОПа. */
  dailyLimit: number;
  /** Шаблон описания для всех заказчиков; null — по умолчанию по типу заказчика (юрлицу свой, templateChoice.ts). */
  templateId: number | null;
}

export type AutoIssueBy = 'today' | 'tasks';

export const AUTO_MIN_DEFAULT = 5;
/** «Менее 20 сделок с делами на сегодня — 2-3 бы накидывал» (Коваленко, 23.12). */
export const AUTO_TODAY_DEFAULT = 20;
export const AUTO_DAILY_DEFAULT = 3;
/** Срок автозадачи — день выдачи, 19:00 (Коваленко и Будковский 29.12: «ставиться должны на сегодня»: менеджеру нечего делать
 *  именно сегодня; до 29.12 — «до конца окна», и задача висела со сроком через две недели). */
export const AUTO_DEADLINE_RULE = 'today';
const LIM_MIN = 1, LIM_MAX = 50;

const intIn = (v: unknown, lo: number, hi: number): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isInteger(n) && n >= lo && n <= hi ? n : null;
};

/** Разбор настройки `auto_issue` (jsonb: { departments: AutoIssueDept[] }). Мусор — пропускаем молча;
 *  strict — бросаем текст ошибки для UI. */
export function parseAutoIssue(v: unknown, strict = false): AutoIssueDept[] {
  const raw = v && typeof v === 'object' ? (Array.isArray(v) ? v : (v as { departments?: unknown }).departments) : null;
  if (!Array.isArray(raw)) { if (strict && v !== undefined && v !== null) throw new Error('Автопостановка: ожидается список отделов'); return []; }
  const out: AutoIssueDept[] = [];
  const seen = new Set<string>();
  for (const x of raw) {
    const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const ropId = typeof o.ropId === 'string' || typeof o.ropId === 'number' ? String(o.ropId).trim() : '';
    if (!/^\d+$/.test(ropId)) { if (strict) throw new Error('Автопостановка: у отдела не указан РОП (Bitrix ID)'); continue; }
    if (seen.has(ropId)) { if (strict) throw new Error(`Автопостановка: отдел РОПа ${ropId} указан дважды`); continue; }
    const minTasks = o.minTasks === undefined ? AUTO_MIN_DEFAULT : intIn(o.minTasks, LIM_MIN, LIM_MAX);
    const dailyLimit = o.dailyLimit === undefined ? AUTO_DAILY_DEFAULT : intIn(o.dailyLimit, LIM_MIN, LIM_MAX);
    const minToday = o.minToday === undefined ? AUTO_TODAY_DEFAULT : intIn(o.minToday, LIM_MIN, LIM_MAX);
    if (minTasks === null || dailyLimit === null || minToday === null) {
      if (strict) throw new Error(`Автопостановка: минимум и лимит в день — целые числа от ${LIM_MIN} до ${LIM_MAX}`);
      continue;
    }
    const tpl = o.templateId === null || o.templateId === undefined || o.templateId === '' ? null : intIn(o.templateId, 1, Number.MAX_SAFE_INTEGER);
    seen.add(ropId);
    // Нет поля — настройка сохранена до 23.12: правило остаётся прежним, само на новое не переключается.
    out.push({ ropId, enabled: o.enabled === true, by: o.by === 'today' ? 'today' : 'tasks', minTasks, minToday, dailyLimit, templateId: tpl });
  }
  return out;
}

// ── Решение по менеджеру ──────────────────────────────────────────────────────

export interface AutoIssueState {
  /** Активных задач повторки по синку sa (статусы 1–3). */
  load: number;
  /** Сделок с делами на сегодня или просроченными. null — не посчитали (сбой чтения): тогда не ставим. */
  dueToday: number | null;
  /** Задачи, поставленные из канбана за сутки, которых синк sa ещё не видит — иначе за 2 минуты до синка
   *  джоб поставил бы ещё одну. */
  pendingIssued: number;
  /** Выдано сегодня (очередь РОПа + автопостановка). */
  issuedToday: number;
  /** У менеджера есть готовая к выдаче позиция очереди РОПа — тогда очередь первая, авто не нужно. */
  hasReadyQueue: boolean;
  /** Неактивен в оргструктуре (уволен/выключен). */
  inactive: boolean;
}

/** null — ставить одну автозадачу; иначе причина, почему нет (для отладки/журнала). */
export function autoIssueBlock(s: AutoIssueState, d: Pick<AutoIssueDept, 'by' | 'minTasks' | 'minToday' | 'dailyLimit'>): string | null {
  if (s.inactive) return 'inactive';
  if (s.hasReadyQueue) return 'queue_first';
  if (d.by === 'today') {
    if (s.dueToday === null) return 'no_data';
    if (s.dueToday + s.pendingIssued >= d.minToday) return 'enough_today';
  } else if (s.load + s.pendingIssued >= d.minTasks) return 'enough_tasks';
  if (s.issuedToday >= d.dailyLimit) return 'daily_limit';
  return null;
}

/** Карточка годится для автопостановки: пул (нет открытой повторной сделки), без задачи, не в очереди,
 *  без открытой сделки в первичной воронке и без висящего «предложил скрыть». */
export function autoEligible(c: KanbanCard): boolean {
  return c.column.startsWith('pool') && !c.task && !c.queued && !c.deal && !c.wrongFunnel && !c.hideRequest;
}

/** «Самый сладкий» заказчик менеджера. excluded — ключи заказчиков, по которым недавно ставили задачу
 *  (синк sa ещё мог не довезти сделку — карточка всё ещё в пуле). */
export function pickSweetest(cards: Iterable<KanbanCard>, excluded: ReadonlySet<string>): { card: KanbanCard; score: number } | null {
  let best: { card: KanbanCard; score: number } | null = null;
  const seen = new Set<string>();
  for (const c of cards) {
    if (seen.has(c.clientKey)) continue;
    seen.add(c.clientKey);
    if (!autoEligible(c)) continue;
    if (excluded.has(c.clientKey) || c.members.some(m => excluded.has(m.key))) continue;
    const score = queueScore(c, 0);
    if (!best || score > best.score
      || (score === best.score && (c.lastDeliveredAt ?? '') > (best.card.lastDeliveredAt ?? ''))
      || (score === best.score && (c.lastDeliveredAt ?? '') === (best.card.lastDeliveredAt ?? '') && c.clientKey < best.card.clientKey)) {
      best = { card: c, score };
    }
  }
  return best;
}

/** Пометка в описании задачи — менеджер и РОП видят, что задача поставлена правилом, а не руками. */
export function autoIssueNote(s: Pick<AutoIssueState, 'load' | 'pendingIssued' | 'dueToday'>, d: Pick<AutoIssueDept, 'by' | 'minTasks' | 'minToday'>): string {
  if (d.by === 'today') {
    return `Автопостановка: у менеджера было ${(s.dueToday ?? 0) + s.pendingIssued} сделок с делами на сегодня при минимуме ${d.minToday} — `
      + 'система взяла самого перспективного заказчика из пула.';
  }
  return `Автопостановка: у менеджера было ${s.load + s.pendingIssued} активных задач повторки при минимуме ${d.minTasks} — `
    + 'система взяла самого перспективного заказчика из пула.';
}

/** Сколько позиций очереди РОПа можно выдать менеджеру сейчас. Отдел на правиле «дела на сегодня» — по нему же
 *  (иначе очередь стоит из-за задач, перенесённых на весну), остальные — по норме активных задач. */
export function queueSlots(s: { load: number; dueToday: number | null; issuedToday: number },
  lim: { managerTaskLimit: number; queueDailyLimit: number }, dept: Pick<AutoIssueDept, 'by' | 'minToday'> | null): number {
  const free = dept?.by === 'today' && s.dueToday !== null ? dept.minToday - s.dueToday : lim.managerTaskLimit - s.load;
  return Math.min(free, lim.queueDailyLimit - s.issuedToday);
}

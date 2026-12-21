// Форматтеры и даты Задачника (общие для доски, недели, «Сегодня» и карточки). Время — МСК.
import type { TaskerMetric, TaskerPerson, TaskerTask, TaskerVerdict } from '../../types';
import { TASKER_KIND_LABELS, TASKER_POSTPONE_PLATE_WORKDAYS } from '../../types';

const TZ = 'Europe/Moscow';
const MSK_OFFSET_MS = 3 * 3600_000;

const num = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const rub = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });

/** Значение метрики в её формате: 12,5 % / 85 000 ₽ / 42. */
export function fmtValue(v: number | null | undefined, format: TaskerMetric['format']): string {
  if (v == null || !Number.isFinite(v)) return '—';
  if (format === 'percent') return `${num.format(v)} %`;
  if (format === 'money') return `${rub.format(v)} ₽`;
  return num.format(v);
}

/** «Фамилия И.» — как в канбанах. */
/** Имя без роли, которую в Битриксе дописывают в ФИО («Ян Руденко РОП», «(РОП) …») — роль подписываем сами. */
export function cleanName(name: string) {
  const s = name.replace(/[([]?(?<!\p{L})(РОП|тренер)(?!\p{L})[)\]]?/giu, ' ').replace(/\s+/g, ' ').trim();
  return s || name.trim();
}

export function shortName(name: string) {
  const parts = cleanName(name).split(/\s+/).filter(Boolean);
  if (parts.length < 2) return parts[0] ?? name;
  const [last, first] = parts.length === 2 ? [parts[1], parts[0]] : [parts[0], parts[1]];
  return `${last} ${first[0]}.`;
}

/** Календарная дата МСК YYYY-MM-DD для ISO-времени или YYYY-MM-DD. */
export function mskDay(iso: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  return new Date(new Date(iso).getTime() + MSK_OFFSET_MS).toISOString().slice(0, 10);
}

export const todayMsk = () => mskDay(new Date().toISOString());

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Понедельник недели, в которую попадает day (YYYY-MM-DD). */
export function mondayOf(day: string): string {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 = вс
  return addDays(day, dow === 0 ? -6 : 1 - dow);
}

/** «11:00» по МСК. */
export const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
/** «17.11» */
export const fmtD = (iso: string | null) => (iso ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T12:00:00Z` : iso).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', timeZone: TZ }) : '—');
/** «17.11, 11:00» */
export const fmtDT = (iso: string | null) => (iso ? `${fmtD(iso)}, ${fmtTime(iso)}` : '—');
/** «пн, 17 нояб.» */
export const fmtDayLong = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Задача ещё не сдана менеджером (для «просрочено»). */
export const isOpen = (t: TaskerTask) => t.status === 'new' || t.status === 'in_progress' || (t.status as string) === 'awaiting_control';

/** Срок прошёл, а задача не сдана. */
export const isOverdue = (t: TaskerTask, now = Date.now()) => isOpen(t) && new Date(t.deadline).getTime() < now;

export const VERDICT_CLS: Record<TaskerVerdict, string> = {
  achieved: 'bg-[var(--color-positive)]/15 text-[var(--color-positive)]',
  improved: 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]',
  no_change: 'bg-[var(--color-negative-soft)] text-[var(--color-negative)]',
  not_enough_data: 'bg-[var(--color-bg-hover)] text-[var(--color-text-muted)]',
  deal_won: 'bg-[var(--color-positive)]/15 text-[var(--color-positive)]',
  deal_moved: 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]',
  deal_lost: 'bg-[var(--color-negative-soft)] text-[var(--color-negative)]',
  deal_stuck: 'bg-[var(--color-negative-soft)] text-[var(--color-negative)]',
};


// ── Колонки доски (правки собрания 23.11) ────────────────────────────────────
// «Ждёт контроля» убрана: РОП закрывает задачу сам с «Что сделано». Старые задачи в статусе 4
// Битрикса (если ещё попадутся) показываем в «В работе» — подтверждать их больше некому.
// «Итог» разделён по знаку результата: «Вырос» (achieved/improved) и «Не вырос» (no_change,
// not_enough_data — серой пометкой).
// «На приёмке» (02.12) — задачи по сделке, которые менеджер завершил в Битриксе (контроль постановщика, статус 4):
// принять или возобновить с комментарием. Колонка показывается, только когда в ней что-то есть (TaskerBoard).
// «На доработку» (правка РОПов 07.12, миграция 318): РОП вернул задачу — пока исполнитель не сдал заново. Показывается,
// когда в ней что-то есть. Повторная сдача → снова «Ждёт контроля»; «Завершена» — только после приёмки РОПа.
export type BoardColumn = 'new' | 'in_progress' | 'rework' | 'review' | 'done' | 'measuring' | 'grown' | 'not_grown';
export const BOARD_COLUMNS: BoardColumn[] = ['new', 'in_progress', 'rework', 'review', 'done', 'measuring', 'grown', 'not_grown'];
export const BOARD_COLUMN_LABELS: Record<BoardColumn, string> = {
  new: 'Новая', in_progress: 'В работе', rework: 'На доработку', review: 'Ждёт контроля', done: 'Завершена', measuring: 'На замере', grown: 'Вырос', not_grown: 'Не вырос',
};
/** Цвет полосы колонки — палитра Google Sheets (main_color_palette). */
export const STATUS_COLOR: Record<BoardColumn, string> = {
  new: '#4a86e8', in_progress: '#ff9900', rework: '#cc4125', review: '#9900ff', done: '#6aa84f', measuring: '#45818e', grown: '#34a853', not_grown: '#ea4335',
};
/** «Вырос»: метрика — достигнуто/рост; сделка — продана или сдвинулась по стадиям. Проиграна/без движения — «Не вырос». */
export const isGrown = (v: TaskerVerdict | null) => v === 'achieved' || v === 'improved' || v === 'deal_won' || v === 'deal_moved';

export function boardColumn(t: TaskerTask): BoardColumn {
  const s = t.status as string;
  // Вердикт закрывает задачу, только когда сервер вывел «result»: у открытой задачи по сделке вердикт — итог
  // автопроверки к сроку, задача остаётся в работе (баг 01.12, repo.deriveStatus).
  if (s === 'result') return isGrown(t.verdict) ? 'grown' : 'not_grown';
  if (s === 'awaiting_control') return 'in_progress';
  if (t.returnedAt && (s === 'new' || s === 'in_progress')) return 'rework';
  return s as BoardColumn;
}

/** Итог замера запирает задачу. Исключение — открытая задача по сделке: её вердикт ставит автопроверка к сроку,
 *  а закрыть (с отчётом) задачу менеджер/РОП всё ещё должны. */
export const verdictLocks = (t: TaskerTask) => !!t.verdict && t.status === 'result';

/** Статусы, которые человек ставит сам (= смена статуса задачи в Битриксе). */
export type MoveTarget = 'new' | 'in_progress' | 'done';
export const MOVE_TARGETS: MoveTarget[] = ['new', 'in_progress', 'done'];

/** Куда задачу можно перевести вручную. Завершённую (в т.ч. «На замере») — обратно в работу,
 *  пока автозамер не поставил вердикт: ошибочное завершение откатывается. После итога — нет:
 *  плохой итог = новая задача (собрание 23.11). */
export function moveTargets(t: TaskerTask): MoveTarget[] {
  // canChangeStatus — с сервера: исполнитель или постановщик; менеджер видит задачу только для чтения.
  if (t.bitrixTaskId == null || verdictLocks(t) || t.canChangeStatus === false) return [];
  const col = boardColumn(t);
  if (col === 'new' || col === 'in_progress') return MOVE_TARGETS.filter(s => s !== col);
  // На доработке: взять в работу (если ещё не взята) и сдать заново.
  if (col === 'rework') return MOVE_TARGETS.filter(s => s !== 'new' && s !== t.status);
  // «Ждёт контроля» — только «Принять» / «Вернуть» с комментарием в карточке (не перетаскиванием).
  if (col === 'review') return [];
  if (col === 'done' || col === 'measuring') return ['in_progress'];
  return [];
}

/** Срок перенесён больше чем на TASKER_POSTPONE_PLATE_WORKDAYS рабочих дней от постановки (собрание 03.12 п.3). */
export const isLongPostponed = (t: TaskerTask) => (t.postponedWorkDays ?? 0) > TASKER_POSTPONE_PLATE_WORKDAYS;
export const postponeLabel = (n: number) => `срок перенесён на +${n} раб. ${plural(n, 'день', 'дня', 'дней')}`;

export function plural(n: number, one: string, few: string, many: string) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}

// ── Поля правок 23.11 — теперь в TaskerTask (миграция 279). Алиасы оставлены для ManagerTaskerBlock.
export { TASKER_KIND_LABELS as TASK_KIND_LABELS } from '../../types';
/** @deprecated поля kind/assignee/doneNote/doneAt есть в TaskerTask — читайте напрямую. */
export const taskExtras = (t: TaskerTask) => t;

/** «Задача по товару» (встреча 17.12): вид 'rop' с темой товарной группы — исполнитель РОП, логист или директор. */
export const isProductTask = (t: Pick<TaskerTask, 'kind' | 'metricGroup'>) => t.kind === 'rop' && t.metricGroup === 'product';
/** Подпись вида задачи: «Задача по товару» вместо «Задача РОПу», остальные — как в TASK_KIND_LABELS. */
export const taskKindLabel = (t: Pick<TaskerTask, 'kind' | 'metricGroup'>) => (isProductTask(t) ? 'Задача по товару' : TASKER_KIND_LABELS[t.kind]);

export type ExecutorRole = 'тренер' | 'РОП' | 'менеджер' | 'постановщик' | 'директор';

/** Кто ведёт задачу (одно поле для карточки и дровера): исполнитель из Битрикса с ролью относительно задачи.
 *  Нет исполнителя — РОП менеджера. У старых задач (бэкфилл 279) исполнитель = сам менеджер. */
export function executorOf(t: TaskerTask): { person: TaskerPerson; role: ExecutorRole | null } | null {
  const p = t.assignee ?? t.rop;
  if (!p) return null;
  // «Задача РОПу» (331): РОП — и «человек задачи», и исполнитель; роль — «РОП», не «сам менеджер».
  const role: ExecutorRole | null = t.kind === 'theory' && t.assignee ? 'тренер'
    : t.kind === 'rop' ? (isProductTask(t) ? null : 'РОП')
    : p.id === t.manager.id ? 'менеджер'
    : t.rop && p.id === t.rop.id ? 'РОП'
    : t.director && p.id === t.director.id ? 'директор'
    : p.id === t.creator.id ? 'постановщик'
    : null;
  return { person: p, role };
}

/** Работа исполнителя — только у него (как executorOnlyOf на сервере, Попов 21.12): задача с контролем не по сделке
 *  или «Задача РОПу», где исполнитель — не постановщик. Остальные принимают / возвращают, переносят срок, пишут в чат. */
export const executorOnly = (t: Pick<TaskerTask, 'kind' | 'taskControl' | 'assignee' | 'creator'>) =>
  t.kind !== 'deal' && !!t.assignee && t.assignee.id !== t.creator.id && (t.kind === 'rop' || !!t.taskControl);

/** Почему в карточке нет кнопок статуса (вместо молчаливо пустого блока). null — менять можно. */
export function statusLockReason(t: TaskerTask): string | null {
  if (verdictLocks(t)) return 'По задаче есть итог замера — она закрыта. Нужен новый подход — поставьте новую задачу.';
  if (t.status === 'review') {
    const who = t.kind === 'deal' ? 'Менеджер' : t.kind === 'rop' && !isProductTask(t) ? 'РОП' : 'Исполнитель';
    return t.canReview ? `${who} завершил задачу — примите работу или верните на доработку.` : `${who} завершил задачу — ждёт контроля постановщиком${t.kind === 'deal' ? ' или РОПом' : t.kind === 'rop' ? '' : ' или директором'}.`;
  }
  if (t.bitrixTaskId == null) return 'Задача ещё не создана в Битриксе — статус можно будет менять после отправки.';
  if (t.canChangeStatus === false && executorOnly(t) && t.assignee) {
    const who = cleanName(t.assignee.name);
    if (t.status === 'new' || t.status === 'in_progress') {
      return `${t.status === 'new' ? 'Поставлена' : 'В работе'} у ${who}. Сдаёт задачу и пишет отчёт исполнитель; когда сдаст — здесь появятся «Принять работу» и «На доработку». `
        + 'Ответить — в чате задачи, срок — «⋯» на карточке → «Перенести срок».';
    }
    return null;
  }
  if (t.canChangeStatus === false) {
    const ex = executorOf(t);
    return `Статус меняет исполнитель${ex ? ` (${cleanName(ex.person.name)})` : ''}, постановщик (${cleanName(t.creator.name)}) или РОП/директор менеджера с правом ставить задачи.`;
  }
  return null;
}

// ── Доска исполнителя «по дням» (собрание 30.11, п.1) ───────────────────────
// РОП/тренер видит не статусы Битрикса, а свою работу по дням: Новые (не на сегодня/завтра) · На сегодня · На завтра ·
// Выполнено. День задачи — по слоту (время работы), без слота — по сроку. Просроченные и прошедший слот без закрытия —
// «На сегодня» (наверху, красным). В «Выполнено» — только закрытием с отчётом; дальше автозамер как раньше.
export type DayColumn = 'd_new' | 'd_today' | 'd_tomorrow' | 'd_rework' | 'd_review' | 'd_done';
export const DAY_COLUMNS: DayColumn[] = ['d_new', 'd_today', 'd_tomorrow', 'd_rework', 'd_review', 'd_done'];
export const DAY_COLUMN_LABELS: Record<DayColumn, string> = {
  d_new: 'Новые', d_today: 'На сегодня', d_tomorrow: 'На завтра', d_rework: 'На доработку', d_review: 'Ждёт контроля', d_done: 'Выполнено',
};
export const DAY_COLOR: Record<DayColumn, string> = {
  d_new: '#4a86e8', d_today: '#ff9900', d_tomorrow: '#45818e', d_rework: '#cc4125', d_review: '#9900ff', d_done: '#6aa84f',
};
/** Колонки, которые показываются, только когда в них есть задачи. */
export const OPTIONAL_COLUMNS = new Set<string>(['rework', 'review', 'd_rework', 'd_review']);

/** День работы по задаче (МСК): слот, без слота — срок. */
export const workDay = (t: TaskerTask) => mskDay(t.slotStart ?? t.deadline);

export function dayColumn(t: TaskerTask, today = todayMsk(), now = Date.now()): DayColumn {
  if (t.status === 'review') return 'd_review';
  if (!isOpen(t)) return 'd_done';
  if (t.returnedAt) return 'd_rework';
  if (isOverdue(t, now)) return 'd_today';
  const d = workDay(t);
  if (d <= today) return 'd_today';
  if (d === addDays(today, 1)) return 'd_tomorrow';
  return 'd_new';
}

/** Порядок внутри дневной колонки: просроченные и «без отчёта» — наверх, дальше по времени работы. */
export function dayOrder(a: TaskerTask, b: TaskerTask): number {
  const ka = isOverdue(a) || a.noReport ? 0 : 1, kb = isOverdue(b) || b.noReport ? 0 : 1;
  if (ka !== kb) return ka - kb;
  return (a.slotStart ?? a.deadline).localeCompare(b.slotStart ?? b.deadline);
}

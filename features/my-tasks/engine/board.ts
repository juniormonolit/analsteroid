// «Мои задачи» 2.0, итерация 1 (my-tasks-2.0-concept.md, разделы 3–4): раскладка задач по колонкам доски, группы внутри
// колонок, загрузка дня и плитки «сделано». Чистые функции без БД — покрыто scripts/assert-my-tasks.ts.
//
// Доска «по срокам» (одна задача — ровно в одной колонке):
//   burning  Горит        — работа на мне (исполнитель / соисполнитель / поставил другому), срок прошёл ≤ 30 дней;
//   today    Сегодня      — срок сегодня (МСК);
//   tomorrow Завтра       — срок завтра;
//   week     Эта неделя   — срок до конца воскресенья;
//   later    Позже        — срок позже, без срока, отложенные;
//   waiting  Ждут меня    — ждёт моей приёмки (≤ 30 дней без движения) | новая, я исполнитель и ещё не принял;
//   control  Сдано        — я исполнитель/соисполнитель, сдал на контроль, ждёт постановщика;
//   done     Сделано      — закрыта за 7 дней, работа была на мне (исполнитель/соисполнитель);
//   backlog  Завалы       — просрочено > 30 дней | ждёт моей приёмки > 30 дней (амнистия, полоса прячется за чипом).
// Группа внутри колонки — моя роль: mine (исполнитель) · help (соисполнитель) · delegated (поставил другому) · watch.
// «Горит» считается только по mine — соисполнитель и «поставил другому» лежат в той же колонке свёрнутыми группами
// (правка владельца 21.12: «Горит 7» было целиком из чужих задач).
// Доска «по статусам»: new · progress (ждёт выполнения, выполняется) · control · deferred · done (7 дней).
import { ACCEPT_BACKLOG_DAYS, BACKLOG_DAYS, daysText, idleDays, isStale, mskDayEnd, overdueDays, rankCompare, rolesOf } from './focus';
import { BX_STATUS, type MyRole, type MyTask } from './types';

const DAY = 86_400_000;
const MSK = 3 * 3600_000;
export const DONE_DAYS = 7;
/** Оценка задачи без своей оценки (решение владельца №3: 30 минут, звонок по сделке — тоже 30 до итерации 3). */
export const DEFAULT_EST_MIN = 30;
/** Рабочих часов в дне для полосы загрузки. */
export const WORK_DAY_MIN = 8 * 60;

export type DeadlineCol = 'backlog' | 'burning' | 'today' | 'tomorrow' | 'week' | 'later' | 'waiting' | 'control' | 'done';
export type StatusCol = 'new' | 'progress' | 'control' | 'deferred' | 'done';
export type RoleGroup = 'mine' | 'help' | 'delegated' | 'watch';

export const DEADLINE_COLS: DeadlineCol[] = ['burning', 'today', 'tomorrow', 'week', 'later', 'waiting', 'control', 'done'];
export const STATUS_COLS: StatusCol[] = ['new', 'progress', 'control', 'deferred', 'done'];
export const ROLE_GROUPS: RoleGroup[] = ['mine', 'delegated', 'help', 'watch'];

export interface BoardItem {
  task: MyTask;
  roles: MyRole[];
  group: RoleGroup;
  /** null — не на доске «по срокам» (например, закрыта давно). */
  col: DeadlineCol | null;
  statusCol: StatusCol | null;
  overdueDays: number;
  /** Без движения 3+ дней (последнее изменение или комментарий). */
  stale: boolean;
  /** Короткое «почему здесь» для карточки. */
  reason: string;
  /** Подпись главной кнопки (итерация 1: открывает окно задачи). */
  action: 'Принять' | 'Сделал' | 'Принять работу' | 'Открыть';
}

/** Полночь (МСК) дня, в котором лежит момент ms, — в UTC-мс. */
export function mskDayStart(ms: number): number {
  return Math.floor((ms + MSK) / DAY) * DAY - MSK;
}
/** YYYY-MM-DD по Москве. */
export const mskYmd = (ms: number) => new Date(ms + MSK).toISOString().slice(0, 10);
/** Понедельник (МСК) недели момента ms. */
export function mskWeekStart(ms: number): number {
  const d0 = mskDayStart(ms);
  const dow = new Date(d0 + MSK).getUTCDay(); // 0 — вс
  return d0 - ((dow + 6) % 7) * DAY;
}

export function groupOf(roles: MyRole[]): RoleGroup {
  if (roles.includes('responsible')) return 'mine';
  if (roles.includes('creator')) return 'delegated';
  if (roles.includes('accomplice')) return 'help';
  return 'watch';
}

const ACTIVE = new Set<number>([BX_STATUS.NEW, BX_STATUS.PENDING, BX_STATUS.IN_PROGRESS]);

function byDeadline(t: MyTask, now: number): DeadlineCol {
  const od = overdueDays(t, now);
  if (od > BACKLOG_DAYS) return 'backlog';
  if (od > 0) return 'burning';
  if (t.status === BX_STATUS.DEFERRED || !t.deadline) return 'later';
  const d = Date.parse(t.deadline);
  const end = mskDayEnd(now);
  if (d <= end) return 'today';
  if (d <= end + DAY) return 'tomorrow';
  if (d < mskWeekStart(now) + 7 * DAY) return 'week';
  return 'later';
}

export function boardItem(t: MyTask, me: string, now: number): BoardItem | null {
  const roles = rolesOf(t, me);
  if (!roles.length) return null;
  const group = groupOf(roles);
  const od = t.status === BX_STATUS.WAITING_CONTROL || t.status === BX_STATUS.DONE || t.status === BX_STATUS.DECLINED ? 0 : overdueDays(t, now);
  const doer = roles.includes('responsible') || roles.includes('accomplice');
  const closedRecently = (t.status === BX_STATUS.DONE) && !!t.closedAt && now - Date.parse(t.closedAt) <= DONE_DAYS * DAY;
  const stale = ACTIVE.has(t.status) && isStale(t, now);
  let col: DeadlineCol | null = null;
  let reason = '';
  let action: BoardItem['action'] = 'Открыть';

  if (t.status === BX_STATUS.DONE || t.status === BX_STATUS.DECLINED) {
    if (closedRecently && doer) { col = 'done'; reason = 'сделано'; }
  } else if (t.status === BX_STATUS.WAITING_CONTROL) {
    if (roles.includes('creator') && t.responsibleId !== me) {
      const idle = idleDays(t, now);
      col = idle > ACCEPT_BACKLOG_DAYS ? 'backlog' : 'waiting';
      reason = idle > ACCEPT_BACKLOG_DAYS ? `ждёт приёмки ${daysText(idle)}` : 'сдана — ждёт вашей приёмки';
      action = 'Принять работу';
    } else if (doer) { col = 'control'; reason = 'сдано — ждёт постановщика'; }
  } else if (ACTIVE.has(t.status) || t.status === BX_STATUS.DEFERRED) {
    col = byDeadline(t, now);
    if (t.status === BX_STATUS.NEW && group === 'mine' && (col === 'later' || col === 'week' || col === 'tomorrow')) {
      col = 'waiting'; reason = 'новая — ещё не принята';
    } else {
      reason = od > 0 ? (group === 'mine' ? `просрочено ${daysText(od)}` : `у исполнителя просрочено ${daysText(od)}`)
        : t.status === BX_STATUS.DEFERRED ? 'отложена' : '';
    }
    if (group === 'mine') action = t.status === BX_STATUS.NEW ? 'Принять' : 'Сделал';
  }

  let statusCol: StatusCol | null = null;
  if (t.status === BX_STATUS.NEW) statusCol = 'new';
  else if (t.status === BX_STATUS.PENDING || t.status === BX_STATUS.IN_PROGRESS) statusCol = 'progress';
  else if (t.status === BX_STATUS.WAITING_CONTROL) statusCol = 'control';
  else if (t.status === BX_STATUS.DEFERRED) statusCol = 'deferred';
  else if (closedRecently) statusCol = 'done';

  if (!col && !statusCol) return null;
  return { task: t, roles, group, col, statusCol, overdueDays: od, stale, reason, action };
}

export function buildBoard(tasks: MyTask[], me: string, now: number): BoardItem[] {
  const out: BoardItem[] = [];
  for (const t of tasks) { const b = boardItem(t, me, now); if (b) out.push(b); }
  return out.sort((a, b) => {
    // Сделанное — свежее сверху; остальное — общий порядок «Фокуса».
    if (a.col === 'done' && b.col === 'done') return String(b.task.closedAt).localeCompare(String(a.task.closedAt));
    return rankCompare(a.task, b.task, now);
  });
}

// ── День: загрузка ────────────────────────────────────────────────────────────────────────────────────────────────
export interface BusyLike { start: string; end: string; allDay?: boolean }

/** Задачи «на день» для загрузки: моя работа (исполнитель) со сроком в этот день (МСК). Сегодня — ещё и горящие. */
export function dayTasks(items: BoardItem[], dayStart: number, now: number): BoardItem[] {
  const end = dayStart + DAY;
  const isToday = dayStart === mskDayStart(now);
  return items.filter(b => b.group === 'mine' && b.task.status !== BX_STATUS.WAITING_CONTROL && b.col !== 'done' && b.col !== 'backlog'
    && b.task.status !== BX_STATUS.DEFERRED
    && ((b.task.deadline && Date.parse(b.task.deadline) >= dayStart && Date.parse(b.task.deadline) < end) || (isToday && b.col === 'burning')));
}

/** Минуты встреч дня в рабочем окне 08–20 (весь день — не считаем: отпуск/выходной). Пересечения склеиваются. */
export function meetingMinutes(busy: BusyLike[], dayStart: number): number {
  const from = dayStart + 8 * 3600_000, to = dayStart + 20 * 3600_000;
  const iv = busy.filter(b => !b.allDay)
    .map(b => [Math.max(from, Date.parse(b.start)), Math.min(to, Date.parse(b.end))] as const)
    .filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  let total = 0, cs = -1, ce = -1;
  for (const [a, b] of iv) {
    if (a > ce) { if (ce > cs) total += ce - cs; cs = a; ce = b; } else ce = Math.max(ce, b);
  }
  if (ce > cs) total += ce - cs;
  return Math.round(total / 60_000);
}

export interface DayLoad { taskMin: number; meetingMin: number; totalMin: number; capacityMin: number; pct: number; tone: 'ok' | 'warn' | 'over' }

/** Полоса загрузки (концепция, раздел 4): зелёная до 85%, жёлтая до 100%, красная выше. */
export function dayLoad(tasksN: number, meetingMin: number, capacityMin = WORK_DAY_MIN): DayLoad {
  const taskMin = tasksN * DEFAULT_EST_MIN;
  const totalMin = taskMin + meetingMin;
  const pct = capacityMin > 0 ? Math.round((totalMin / capacityMin) * 100) : 0;
  return { taskMin, meetingMin, totalMin, capacityMin, pct, tone: pct > 100 ? 'over' : pct > 85 ? 'warn' : 'ok' };
}

export const fmtMin = (m: number) => {
  const h = Math.floor(m / 60), mm = m % 60;
  return h && mm ? `${h} ч ${mm} мин` : h ? `${h} ч` : `${mm} мин`;
};

/** Срок относительно сейчас для карточки: «сегодня 15:00», «завтра 10:00», «пт 12:00», «25.12», «−3 дн.». */
export function relDeadline(deadline: string | null, now: number): string | null {
  if (!deadline) return null;
  const d = Date.parse(deadline);
  if (!Number.isFinite(d)) return null;
  const hm = new Date(d + MSK).toISOString().slice(11, 16);
  const day0 = mskDayStart(now), dd = mskDayStart(d);
  const diff = Math.round((dd - day0) / DAY);
  if (d < now && diff < 0) return `−${Math.max(1, Math.ceil((now - d) / DAY))} дн.`;
  if (diff === 0) return `сегодня ${hm}`;
  if (diff === 1) return `завтра ${hm}`;
  if (diff > 1 && diff < 7) return `${['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'][new Date(d + MSK).getUTCDay()]} ${hm}`;
  return new Date(d + MSK).toISOString().slice(5, 10).split('-').reverse().join('.');
}

// ── Плитки «сделано» ────────────────────────────────────────────────────────────────────────────────────────────────
export interface DoneTiles {
  today: number;
  /** С понедельника (МСК). */
  week: number;
  /** «В срок %» за 30 дней: закрыто не позже срока / закрыто со сроком; null — закрытых со сроком нет. */
  onTimePct: number | null;
  onTimeBase: number;
  /** Закрыто по дням за 14 дней (последний — сегодня) — спарклайн. */
  spark: number[];
}

export function doneTiles(daily: { day: string; n: number; withDeadline: number; onTime: number }[], now: number): DoneTiles {
  const by = new Map(daily.map(d => [d.day, d]));
  const today0 = mskDayStart(now);
  const week0 = mskWeekStart(now);
  const spark: number[] = [];
  for (let i = 13; i >= 0; i--) spark.push(by.get(mskYmd(today0 - i * DAY))?.n ?? 0);
  let week = 0, base = 0, on = 0;
  const from30 = today0 - 29 * DAY;
  for (const d of daily) {
    const ms = Date.parse(`${d.day}T00:00:00+03:00`);
    if (ms >= week0) week += d.n;
    if (ms >= from30) { base += d.withDeadline; on += d.onTime; }
  }
  return { today: by.get(mskYmd(today0))?.n ?? 0, week, onTimePct: base ? Math.round((on / base) * 100) : null, onTimeBase: base, spark };
}

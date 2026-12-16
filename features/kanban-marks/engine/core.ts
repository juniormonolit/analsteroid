// «Недавние» и «Избранное» окон задач канбанов (16.12, владелец: «история последних открытых задач и избранное,
// сворачиваемое»). Общая часть больших чеков и повторки. Чистые функции — без БД и сети (npm run test:kanban-marks).
//
// Сервер хранит только свои записи пользователя: доска, id задачи, когда открывал, когда в избранном и заголовок,
// который он видел в шапке окна (migrations/329). Строку (сумма, колонка, статус) доска собирает сама из уже
// загруженных карточек — то есть только из того, что пользователю видно сейчас (зона, права). Карточки нет на доске
// (закрыта, ушла из зоны, отфильтрована) — строка серая, только сохранённый заголовок.

export type MarksBoard = 'big' | 'repeat';
export const MARKS_BOARDS: readonly MarksBoard[] = ['big', 'repeat'];
export const RECENT_SHOWN = 15;
export const RECENT_KEEP = 50;
export const FAVORITES_MAX = 100;
export const TITLE_MAX = 160;

export interface TaskMark { taskId: number; title: string | null; openedAt: string | null; favoriteAt: string | null }
export interface MarksResponse { favorites: TaskMark[]; recent: TaskMark[] }
export type MarksOp = 'open' | 'fav' | 'unfav';
export interface MarksPost { board: MarksBoard; taskId: number; op: MarksOp; title?: string | null }

export class MarksInputError extends Error {}

export const isBoard = (v: unknown): v is MarksBoard => typeof v === 'string' && (MARKS_BOARDS as readonly string[]).includes(v);

/** Тело POST → проверенное (MarksInputError — 400). */
export function parseMarksPost(raw: unknown): MarksPost {
  const b = (raw ?? {}) as Record<string, unknown>;
  if (!isBoard(b.board)) throw new MarksInputError('Неизвестная доска');
  const taskId = Number(b.taskId);
  if (!Number.isInteger(taskId) || taskId <= 0 || taskId > 2_000_000_000) throw new MarksInputError('Некорректная задача');
  if (b.op !== 'open' && b.op !== 'fav' && b.op !== 'unfav') throw new MarksInputError('Неизвестное действие');
  return { board: b.board, taskId, op: b.op, title: cleanTitle(b.title) };
}

export function cleanTitle(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX);
  return s || null;
}

/** Строки БД (свежие по opened_at сверху) → ответ: избранное (новые в избранном сверху) и недавние без избранного. */
export function splitMarks(rows: readonly TaskMark[], shown = RECENT_SHOWN): MarksResponse {
  const favorites = rows.filter(r => r.favoriteAt).sort((a, b) => (b.favoriteAt ?? '').localeCompare(a.favoriteAt ?? ''));
  const recent = rows.filter(r => r.openedAt && !r.favoriteAt).sort((a, b) => (b.openedAt ?? '').localeCompare(a.openedAt ?? '')).slice(0, shown);
  return { favorites, recent };
}

/** Тот же переход, что сделает сервер, — для оптимистичного обновления и мока (без обрезки до 50 — её делает БД). */
export function applyMark(rows: readonly TaskMark[], p: MarksPost, nowIso: string): TaskMark[] {
  const cur = rows.find(r => r.taskId === p.taskId);
  const rest = rows.filter(r => r.taskId !== p.taskId);
  const base: TaskMark = cur ?? { taskId: p.taskId, title: null, openedAt: null, favoriteAt: null };
  const title = p.title ?? base.title;
  const next: TaskMark =
    p.op === 'open' ? { ...base, title, openedAt: nowIso }
    : p.op === 'fav' ? { ...base, title, favoriteAt: base.favoriteAt ?? nowIso }
    : { ...base, title, favoriteAt: null };
  return next.openedAt || next.favoriteAt ? [next, ...rest] : rest;
}

const MSK = 'Europe/Moscow';
const dayKey = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: MSK });

/** «12:40» сегодня, «вчера, 18:05», «14.12» раньше, «14.12.2025» в прошлом году (по Москве). */
export function whenLabel(iso: string | null, now = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const time = d.toLocaleTimeString('ru-RU', { timeZone: MSK, hour: '2-digit', minute: '2-digit' });
  if (dayKey(d) === dayKey(now)) return time;
  if (dayKey(d) === dayKey(new Date(now.getTime() - 86_400_000))) return `вчера, ${time}`;
  const sameYear = dayKey(d).slice(0, 4) === dayKey(now).slice(0, 4);
  return d.toLocaleDateString('ru-RU', { timeZone: MSK, day: '2-digit', month: '2-digit', ...(sameYear ? {} : { year: 'numeric' }) });
}

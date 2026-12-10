// Навигация между задачами — общая для окон больших чеков, повторки и Задачника (ТЗ 08.12 «единый канбан», этап 5 =
// ТЗ 07.12 «единое окно», шаг 5). Два хранилища:
//  • «Недавние задачи» — localStorage `task-window:recent:<login>`: последние 10 открытых задач из ЛЮБОГО раздела
//    (раздел, id, заголовок с экрана, когда открыта). ПДн сверх того, что уже видно в шапке окна, не пишем: телефонов,
//    сумм, текстов — нет. Пишется при открытии окна.
//  • «След» вкладки — sessionStorage `task-window:trail`: цепочка задач, открытых в этой вкладке (= «сессия окна»), по
//    ней кнопка «← Предыдущая». Возврат на предпоследнюю (кнопкой ← или браузерным «Назад» — ?task= пушится в историю)
//    снимает верхнюю, так что ← ← ← идёт назад по цепочке, а не качается между двумя задачами. Возврат — только явный
//    (markBack: ← или popstate); «закрыл B, открыл A с доски» — это шаг вперёд, ← тогда ведёт на B.
// Всё в try/catch: в iframe Битрикса и в приватном окне хранилище бывает недоступно — тогда просто нет кнопок.

// Запросы логистам (10.12): у логиста — доска /logist-kanban, у менеджера — ЛК /profile/logist-requests (на доску
// менеджеру нельзя), поэтому два раздела: задача из «Недавних» открывается там, где её открывали.
export type TaskSection = 'big' | 'repeat' | 'tasker' | 'logist' | 'logist-my';

export const TASK_SECTIONS: Record<TaskSection, { label: string; path: string }> = {
  big: { label: 'Большие чеки', path: '/big-deals-kanban' },
  repeat: { label: 'Повторные', path: '/repeat-kanban' },
  tasker: { label: 'Задачник', path: '/tasker' },
  logist: { label: 'Канбан логиста', path: '/logist-kanban' },
  'logist-my': { label: 'Запросы логистам', path: '/profile/logist-requests' },
};

export interface TaskRef { section: TaskSection; id: number; title: string }
export interface RecentTask extends TaskRef { at: number }

export const RECENT_LIMIT = 10;
const RECENT_PREFIX = 'task-window:recent';
const TRAIL_KEY = 'task-window:trail';
const TRAIL_LIMIT = 50;
const TITLE_MAX = 120;

export const recentKey = (login: string | null) => `${RECENT_PREFIX}:${login ?? 'anon'}`;
const same = (a: { section: TaskSection; id: number }, b: { section: TaskSection; id: number }) => a.section === b.section && a.id === b.id;
const isSection = (s: unknown): s is TaskSection => typeof s === 'string' && Object.prototype.hasOwnProperty.call(TASK_SECTIONS, s);

function parse<T>(raw: string | null, ok: (x: unknown) => x is T): T[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter(ok) : [];
  } catch { return []; }
}
const isRef = (x: unknown): x is TaskRef => {
  const o = x as TaskRef | null;
  return !!o && isSection(o.section) && Number.isInteger(o.id) && o.id > 0 && typeof o.title === 'string';
};
const isRecent = (x: unknown): x is RecentTask => isRef(x) && typeof (x as RecentTask).at === 'number';

function storage(kind: 'local' | 'session'): Storage | null {
  try { return typeof window === 'undefined' ? null : kind === 'local' ? window.localStorage : window.sessionStorage; } catch { return null; }
}

/** Чистая логика списка «Недавние»: открытая — наверх, без дублей, не больше limit. */
export function pushRecent(list: RecentTask[], t: TaskRef, at: number, limit = RECENT_LIMIT): RecentTask[] {
  const entry: RecentTask = { section: t.section, id: t.id, title: t.title.slice(0, TITLE_MAX), at };
  return [entry, ...list.filter(x => !same(x, t))].slice(0, limit);
}

/** Чистая логика следа: та же сверху — ничего; вернулись назад на предпоследнюю — снять верхнюю; иначе — добавить. */
export function stepTrail(trail: TaskRef[], t: TaskRef, back = false, limit = TRAIL_LIMIT): TaskRef[] {
  const top = trail[trail.length - 1];
  const entry: TaskRef = { section: t.section, id: t.id, title: t.title.slice(0, TITLE_MAX) };
  if (top && same(top, t)) return [...trail.slice(0, -1), entry];
  const prev = trail[trail.length - 2];
  if (back && prev && same(prev, t)) return [...trail.slice(0, -2), entry];
  return [...trail, entry].slice(-limit);
}

export function readRecent(login: string | null): RecentTask[] {
  return parse(storage('local')?.getItem(recentKey(login)) ?? null, isRecent).slice(0, RECENT_LIMIT);
}
export function readTrail(): TaskRef[] {
  return parse(storage('session')?.getItem(TRAIL_KEY) ?? null, isRef);
}

// Отметка «идём назад» (← или popstate) живёт BACK_TTL: следующее открытие в этот срок — возврат, позже — обычный шаг.
const BACK_TTL = 3000;
let backAt = 0;
export function markBack(): void { backAt = Date.now(); }
// Браузерное «Назад» / жест «назад» в PWA. Слушатель на модуль, а не на окно: при возврате в другой раздел окно
// размонтируется раньше, чем событие дойдёт до его слушателя.
if (typeof window !== 'undefined') window.addEventListener('popstate', markBack);

/** Окно открыто на задаче t: обновить «Недавние» (если логин известен) и след вкладки. */
export function rememberOpened(t: TaskRef, login: string | null | undefined): void {
  try {
    if (login !== undefined) {
      const ls = storage('local');
      ls?.setItem(recentKey(login), JSON.stringify(pushRecent(readRecent(login), t, Date.now())));
    }
    const back = Date.now() - backAt < BACK_TTL;
    storage('session')?.setItem(TRAIL_KEY, JSON.stringify(stepTrail(readTrail(), t, back)));
  } catch { /* квота / запрет хранилища — навигация просто без истории */ }
}

/** Предыдущая задача в этой вкладке для открытой t (null — некуда). */
export function previousOf(t: { section: TaskSection; id: number }, trail: TaskRef[] = readTrail()): TaskRef | null {
  const top = trail[trail.length - 1];
  if (!top || !same(top, t)) return null;
  return trail[trail.length - 2] ?? null;
}

/**
 * Адрес окна задачи. Тот же раздел — текущий адрес с заменой ?task= (фильтры доски сохраняются); другой раздел —
 * его страница с ?task= (и ?mock=1, если смотрим демо — иначе в dev-превью без входа уедем на пустую страницу).
 */
export function taskHref(t: { section: TaskSection; id: number }, here: { pathname: string; search: string }): string {
  const cur = new URLSearchParams(here.search);
  const path = TASK_SECTIONS[t.section].path;
  // endsWith — вход из Битрикса /bx/big-deals-kanban тоже «тот же раздел».
  if (here.pathname === path || here.pathname.endsWith(path)) {
    cur.set('task', String(t.id));
    return `${here.pathname}?${cur.toString()}`;
  }
  const next = new URLSearchParams({ task: String(t.id) });
  if (cur.get('mock') === '1') next.set('mock', '1');
  return `${path}?${next.toString()}`;
}

// Соисполнители и наблюдатели открытых задач проекта «Повторные продажи» — из живого Битрикса.
//
// 15.12, жалоба Руденко (РОП, 1990): задача 176420 «ждёт контроля», он соисполнитель — а «Мои задачи»
// на доске её не показывали. Копия sa.bitrix_task_current приходит из Roan (ops/roan-sync.py) и участников
// не несёт: из 50 последних задач группы 118 со статусом 4 у 44 в Битриксе есть соисполнители/наблюдатели,
// в копии — пусто у всех 44. Наш журнал (repeat_kanban_events) знает только задачи, поставленные из Монолитики.
//
// Поэтому: открытые задачи группы 118 (всё, кроме «завершена»; отложенные тоже — их немного) читаем из
// Битрикса одним batch (tasks.task.list по 50, ~960 задач = ~20 страниц), только ID/ACCOMPLICES/AUDITORS.
// Кэш в памяти процесса, обновляется в фоне раз в 4 мин по запросу доски; доска его не ждёт — до первой
// сборки (и если Битрикс не ответил) участники как раньше: копия + журнал. Битрикс — только чтение.
import { bx } from '@/lib/bitrix/notify';
import { REPEAT_PROJECT_GROUP_ID } from './config';

/** Участники одной задачи: соисполнители и наблюдатели (Битрикс-id строками). */
export type LiveParticipants = Map<number, string[]>;

const TTL_MS = 4 * 60_000;
const FAIL_PAUSE_MS = 60_000;
const PAGE = 50;
/** Страниц в одном batch (лимит Битрикса — 50 команд). */
const PAGES_PER_BATCH = 25;
/** Предохранитель: больше 5000 открытых задач проекта не бывает (15.12 — 959). */
const MAX_PAGES = 100;

interface State { at: number; map: LiveParticipants | null; inflight: Promise<void> | null; failedAt: number }
const g = globalThis as unknown as { __repeatLiveParticipants?: State };
const state: State = (g.__repeatLiveParticipants ??= { at: 0, map: null, inflight: null, failedAt: 0 });

const ids = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(x => String(x)).filter(x => /^\d+$/.test(x) && x !== '0') : [];

/** Строка команды batch: tasks.task.list с фильтром проекта и страницей start. */
export function pageCommand(start: number, groupId = REPEAT_PROJECT_GROUP_ID): string {
  const p = new URLSearchParams();
  p.set('filter[GROUP_ID]', String(groupId));
  p.set('filter[!STATUS]', '5');
  ['ID', 'ACCOMPLICES', 'AUDITORS'].forEach((f, i) => p.set(`select[${i}]`, f));
  p.set('order[ID]', 'asc');
  p.set('start', String(start));
  return `tasks.task.list?${p.toString()}`;
}

/** Разбор ответа одной страницы в карту «задача → участники». Возвращает число задач на странице. */
export function absorbPage(page: unknown, into: LiveParticipants): number {
  const tasks = (page as { tasks?: { id?: unknown; accomplices?: unknown; auditors?: unknown }[] } | null)?.tasks ?? [];
  for (const t of tasks) {
    const id = Number(t.id);
    if (!Number.isFinite(id) || id <= 0) continue;
    into.set(id, [...new Set([...ids(t.accomplices), ...ids(t.auditors)])]);
  }
  return tasks.length;
}

type BatchCall = (cmd: Record<string, string>) => Promise<Record<string, unknown>>;

const realBatch: BatchCall = async cmd => {
  const webhook = process.env.BITRIX_WEBHOOK_URL ?? '';
  if (!webhook) throw new Error('Не задан BITRIX_WEBHOOK_URL');
  const res = await bx(webhook, 'batch', { halt: 0, cmd }) as { result?: { result?: Record<string, unknown>; result_error?: Record<string, unknown> } };
  const errs = res.result?.result_error;
  if (errs && !Array.isArray(errs) && Object.keys(errs).length) throw new Error(`batch: ${JSON.stringify(errs).slice(0, 300)}`);
  return res.result?.result ?? {};
};

/** Полная выборка открытых задач проекта. Бросает, если Битрикс не ответил (кэш тогда не трогаем). */
export async function loadLiveParticipants(call: BatchCall = realBatch): Promise<LiveParticipants> {
  const out: LiveParticipants = new Map();
  for (let first = 0; first < MAX_PAGES; first += PAGES_PER_BATCH) {
    const cmd: Record<string, string> = {};
    for (let i = first; i < first + PAGES_PER_BATCH; i++) cmd[`p${i}`] = pageCommand(i * PAGE);
    const res = await call(cmd);
    let last = PAGE;
    for (let i = first; i < first + PAGES_PER_BATCH; i++) {
      last = absorbPage(res[`p${i}`], out);
      if (last < PAGE) break;
    }
    if (last < PAGE) return out;
  }
  return out;
}

function refresh(call?: BatchCall): Promise<void> {
  if (state.inflight) return state.inflight;
  state.inflight = loadLiveParticipants(call)
    .then(map => { state.map = map; state.at = Date.now(); })
    .catch(e => { state.failedAt = Date.now(); console.warn('[repeat-kanban] участники задач из Битрикса:', e instanceof Error ? e.message : e); })
    .finally(() => { state.inflight = null; });
  return state.inflight;
}

/** Последний снимок (null — ещё не собран). Устарел — запускает обновление в фоне, не дожидаясь его. */
export function liveParticipants(): LiveParticipants | null {
  const now = Date.now();
  const stale = now - state.at > TTL_MS;
  if (stale && !state.inflight && now - state.failedAt > FAIL_PAUSE_MS && process.env.BITRIX_WEBHOOK_URL) void refresh();
  return state.map;
}

/** Для тестов: дождаться сборки с подменённым batch и сбросить состояние. */
export const __test = {
  refresh: (call: BatchCall) => refresh(call),
  reset: () => { state.at = 0; state.map = null; state.inflight = null; state.failedAt = 0; },
};

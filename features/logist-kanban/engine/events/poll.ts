// Страховочный опрос + фоновая задача модуля событий (регистрирует оркестратор в instrumentation.ts).
//
// Тик (раз в 5 мин, наложение тиков исключено):
//  1. payload_raw — подхват новых строк (дозаливка истории — до 20 страниц по 5000 за тик, пока не догонит).
//  2. Сверка статусов открытых задач 29 проектов — не чаще раза в 30 мин: один tasks.task.list по всем проектам
//     (≈130 задач = 3 запроса), плюс открытые по журналу, но пропавшие из списка (закрылись) — по ID пачкой.
//  3. Чаты открытых задач — по задаче не чаще раза в 30 мин (сообщение в чат даёт событие ~1 из 10), только
//     8–21 МСК, как у комментариев канбана повторки (features/repeat-kanban/engine/taskNotes.ts). Один batch
//     im.dialog.messages.get на 50 чатов.
import type { TaskSnapshot } from './contract';
import { listOpenTasks, listTasksByIds } from './bitrix';
import { syncFromPayloadRaw, type BackfillResult } from './backfill';
import { getCursor, loadChats, logistGroupIds, openTasksByJournal, setCursor } from './repo';
import { applySnapshot, refreshChats } from './sync';

export const STATUS_EVERY_MS = 30 * 60_000;
import { CHAT_EVERY_MS, chatsDue } from './chat';
const STATUS_CURSOR = 'poll_status_at';
const mskHour = (ms: number) => new Date(ms + 3 * 3600_000).getUTCHours();

export interface PollResult {
  payload: BackfillResult | null;
  statusChecked: number;
  transitions: number;
  chatsChecked: number;
  chatsChanged: number;
  skipped?: string;
}

/** Сверка статусов открытых задач (если пора) и чатов. */
export async function pollOpenTasks(now = Date.now(), o: { force?: boolean } = {}): Promise<Omit<PollResult, 'payload'>> {
  const groups = [...await logistGroupIds()];
  const out = { statusChecked: 0, transitions: 0, chatsChecked: 0, chatsChanged: 0 };
  if (!groups.length) return { ...out, skipped: 'нет проектов логистов (logist_queues)' } as Omit<PollResult, 'payload'>;
  const lastStatus = await getCursor(STATUS_CURSOR);
  const statusDue = o.force || now - lastStatus * 1000 >= STATUS_EVERY_MS;
  const workHours = mskHour(now) >= 8 && mskHour(now) < 21;
  if (!statusDue && !workHours) return out;

  const groupSet = new Set(groups);
  const ours = (l: TaskSnapshot[]) => l.filter(s => s.groupId !== null && groupSet.has(s.groupId));
  let openOurs: TaskSnapshot[];
  if (statusDue) {
    // Открытые сейчас — из Битрикса (нужны и для чатов: chat_id, постановщик, исполнитель).
    openOurs = ours(await listOpenTasks(groups));
  } else {
    // Статус не пора: в Битрикс — только за задачами, у которых пора перечитать чат (по ID, одной пачкой).
    const ids = (await openTasksByJournal(groups)).map(x => x.taskId);
    const chats = await loadChats(ids);
    const dueIds = ids.filter(id => {
      const c = chats.get(id);
      if (c?.chatResolved && !c.chatId) return false; // у задачи нет чата
      return !c?.checkedAt || now - Date.parse(c.checkedAt) >= CHAT_EVERY_MS;
    });
    openOurs = dueIds.length ? ours(await listTasksByIds(dueIds.slice(0, 500))) : [];
  }

  // Что прочитали из Битрикса — сверяем со журналом (запрос уже сделан, сверка бесплатна).
  for (const s of openOurs) {
    if (await applySnapshot(s, 'poll', { event: 'poll', statusChecked: true })) out.transitions++;
    out.statusChecked++;
  }
  if (statusDue) {
    // Открытые по журналу, но пропавшие из списка — закрылись (5/7) или ушли из проекта: перечитать по ID.
    const openIds = new Set(openOurs.map(s => s.taskId));
    const gone = (await openTasksByJournal(groups)).map(x => x.taskId).filter(id => !openIds.has(id));
    for (const s of await listTasksByIds(gone.slice(0, 500))) {
      if (await applySnapshot(s, 'poll', { event: 'poll', statusChecked: true })) out.transitions++;
      out.statusChecked++;
    }
    await setCursor(STATUS_CURSOR, Math.floor(now / 1000));
  }

  if (workHours) {
    const chats = await loadChats(openOurs.map(s => s.taskId));
    const due = chatsDue(openOurs, new Map(openOurs.map(s => [s.taskId, chats.get(s.taskId)?.checkedAt ?? null])), now);
    out.chatsChecked = due.length;
    if (due.length) out.chatsChanged = await refreshChats(due, 'poll');
  }
  return out;
}

// ── фоновая задача ────────────────────────────────────────────────────────────────────────
const g = globalThis as unknown as { __logistEventsTickRunning?: boolean };

/**
 * Один тик фоновой задачи «logistTaskEvents». Не бросает; повторный вызов во время работы — пропуск.
 * 42P01 (миграция 312 не накачена) — молча пропускает.
 */
export async function logistTaskEventsTick(): Promise<PollResult | null> {
  if (g.__logistEventsTickRunning) return null;
  g.__logistEventsTickRunning = true;
  const res: PollResult = { payload: null, statusChecked: 0, transitions: 0, chatsChecked: 0, chatsChanged: 0 };
  try {
    try {
      res.payload = await syncFromPayloadRaw({ maxPages: 20 });
    } catch (e) {
      if ((e as { code?: string })?.code === '42P01') return null;
      console.warn('[logist-events] payload_raw:', e instanceof Error ? e.message : e);
    }
    try {
      Object.assign(res, await pollOpenTasks());
    } catch (e) {
      if ((e as { code?: string })?.code === '42P01') return null;
      console.warn('[logist-events] опрос открытых задач:', e instanceof Error ? e.message : e);
    }
    if (res.payload?.written || res.transitions || res.chatsChanged) {
      console.log('[logist-events] тик:', JSON.stringify({
        payloadScanned: res.payload?.scanned, payloadWritten: res.payload?.written, payloadDone: res.payload?.done,
        statusChecked: res.statusChecked, transitions: res.transitions, chatsChecked: res.chatsChecked, chatsChanged: res.chatsChanged,
      }));
    }
    return res;
  } finally {
    g.__logistEventsTickRunning = false;
  }
}

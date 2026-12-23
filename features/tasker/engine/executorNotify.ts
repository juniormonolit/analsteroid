// Напоминания исполнителю задач Задачника — РОПу/тренеру (собрание 30.11, ТЗ tz/2026-11-30_tasker.md п.3; миграция 305).
// До этого единственным касанием было уведомление Битрикса за сутки до срока — РОПы задачи не двигали.
// Бот «Аналитик» (функция tasker_executor_notify) пишет исполнителю одним сообщением на вид:
//   unplanned  — на следующий день после постановки (и позже, до 3 дней), если у «Практики» нет времени: «когда возьмёшь
//                в работу?» — один раз на задачу;
//   today_list — утром (с 09:00 МСК) список «сегодня с кем работа» (задачи со слотом на сегодня) — раз в день;
//   due_today  — в день срока с 15:00 МСК, если задача не закрыта — раз в день на задачу. Менеджер уже отмечен «был» на
//                занятии (жалоба тренера 23.12: «задачи не закрыты, хотя закрывал их на прошлой неделе») — не «сегодня
//                срок», а что осталось: нажать «Проведено» на занятии, оно закроет задачи всех отмеченных.
// Только будни. Журнал «что уже отправили» — tasker_executor_notices (повторов нет даже после рестарта).
// Задачи, где исполнитель — сам менеджер (старые) и задачи по сделке — не трогаем: это не работа РОПа.
// Выключенная функция бота — тик ничего не делает (включение пришлёт актуальное, без лавины старого: окна узкие —
// сегодня / последние 3 дня).
import 'server-only';
import { systemDb } from '@/lib/db/clients';
import { channelEnabled, sendBitrixBotMessage } from '@/lib/bitrix/notify';
import { appBaseUrl, loadMetricDefs } from './config';
import { heldMessage, splitDue } from './executorDueShared';

const CHANNEL = 'tasker_executor_notify' as const;
const EVERY_MS = 10 * 60_000;
let lastRun = 0;

interface Row {
  id: string; executor_bitrix_id: string; manager_name: string | null; manager_bitrix_id: string; metric_id: string;
  kind: string | null; slot_start: Date | null; deadline: Date;
  /** Отмечен «был» на занятии задачи: id, тема и начало занятия (null — не отмечен или занятия нет). */
  attended_event: string | null; event_title: string | null; event_start: Date | null;
}

type Kind = 'unplanned' | 'today_list' | 'due_today';

const mskNow = () => new Date(Date.now() + 3 * 3600_000);
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const hm = (d: Date) => new Date(d.getTime() + 3 * 3600_000).toISOString().slice(11, 16);
const link = (id: string, text: string) => `[URL=${appBaseUrl()}/tasker?task=${id}]${text}[/URL]`;

const OPEN = `t.cancelled_at IS NULL AND t.verdict IS NULL AND t.bitrix_task_id IS NOT NULL
  AND COALESCE(t.bitrix_status, 2) NOT IN (4, 5, 7) AND t.done_at IS NULL
  AND COALESCE(t.kind, 'practice') <> 'deal'
  AND t.executor_bitrix_id IS NOT NULL AND t.executor_bitrix_id ~ '^[0-9]+$' AND t.executor_bitrix_id <> t.manager_bitrix_id`;

async function rows(where: string, params: unknown[]): Promise<Row[]> {
  const r = await systemDb().query<Row>(
    // Задача записана на занятие тренера — время берём у занятия (его переносят в расписании, а не в задаче;
    // жалоба Будковского 02.12: перенёс на четверг, а утром в среду пришло «09:30 Махина»).
    `SELECT t.id, t.executor_bitrix_id, t.manager_name, t.manager_bitrix_id, t.metric_id, t.kind,
            CASE WHEN t.training_event_id IS NOT NULL THEN ev.start_at ELSE t.slot_start END AS slot_start, t.deadline,
            CASE WHEN x.attended THEN ev.id END AS attended_event, ev.title AS event_title, ev.start_at AS event_start
       FROM tasker_tasks t
       LEFT JOIN tasker_training_events ev ON ev.id = t.training_event_id AND ev.cancelled_at IS NULL
       LEFT JOIN tasker_training_enrollments x ON x.event_id = ev.id AND x.manager_bitrix_user_id = t.manager_bitrix_id
      WHERE ${OPEN} AND ${where}
      ORDER BY t.executor_bitrix_id, COALESCE(CASE WHEN t.training_event_id IS NOT NULL THEN ev.start_at ELSE t.slot_start END, t.deadline), t.id`, params);
  return r.rows;
}

function byExecutor(list: Row[]): Map<string, Row[]> {
  const m = new Map<string, Row[]>();
  for (const r of list) m.set(r.executor_bitrix_id, [...(m.get(r.executor_bitrix_id) ?? []), r]);
  return m;
}

async function journal(kind: Kind, day: string, executor: string, taskIds: string[]): Promise<void> {
  for (const id of taskIds) {
    await systemDb().query(
      `INSERT INTO tasker_executor_notices (task_id, kind, day, executor_bitrix_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [id, kind, day, executor]);
  }
}

/** Сообщения напоминаний (чистая функция — текст для бота). */
export function executorMessage(kind: Kind, list: { id: string; who: string; topic: string; time?: string | null }[]): string {
  const line = (x: (typeof list)[number]) => `• ${x.time ? `[B]${x.time}[/B] ` : ''}${link(x.id, x.who)} — «${x.topic}»`;
  switch (kind) {
    case 'unplanned': return [
      `[B]Когда возьмёте в работу?[/B] ${list.length > 1 ? 'Задачи' : 'Задача'} Задачника без времени:`,
      ...list.map(line),
      'Поставьте время работы с менеджером в карточке задачи (кнопка «Запланировать») — оно встанет вам и менеджеру в календарь.',
    ].join('\n');
    case 'today_list': return [`[B]Сегодня работа с менеджерами[/B] (МСК):`, ...list.map(line),
      'Закрывайте задачу в Задачнике с отчётом «Что сделано» — без него задача не закроется.'].join('\n');
    case 'due_today': return [`⏰ [B]Сегодня срок[/B] — ${list.length > 1 ? 'задачи не закрыты' : 'задача не закрыта'}:`, ...list.map(line),
      'Закройте с отчётом «Что сделано» или перенесите срок в карточке задачи.'].join('\n');
  }
}

/** Тик (из taskerTick): раз в 10 минут, будни. Таблицы 305 нет — молча. */
export async function remindExecutors(force = false): Promise<{ sent: number } | null> {
  if (!force && Date.now() - lastRun < EVERY_MS) return null;
  lastRun = Date.now();
  const now = mskNow();
  const dow = now.getUTCDay();
  if (dow === 0 || dow === 6) return { sent: 0 };
  const today = ymd(now);
  const hour = now.getUTCHours();
  if (hour < 9 || hour >= 20) return { sent: 0 };
  // Выключенная функция — не ходим в БД и не пишем «disabled» в журнал бота каждые 10 минут.
  if (!(await channelEnabled(CHANNEL).catch(() => false))) return { sent: 0 };
  const labels = await loadMetricDefs().then(ms => new Map(ms.map(m => [m.id, m.label]))).catch(() => new Map<string, string>());
  const item = (r: Row, withTime = false) => ({
    id: r.id, who: r.manager_name ?? `#${r.manager_bitrix_id}`, topic: labels.get(r.metric_id) ?? r.metric_id,
    time: withTime && r.slot_start ? hm(r.slot_start) : null,
  });
  let sent = 0;
  const send = async (kind: Kind, executor: string, list: Row[], withTime = false, text?: string) => {
    if (!list.length) return;
    const ok = await sendBitrixBotMessage(executor, text ?? executorMessage(kind, list.map(r => item(r, withTime))), undefined, CHANNEL,
      { kind: `tasker_executor_${kind}`, entityType: 'tasker_task', entityId: list.map(r => r.id).join(',') })
      .catch(e => { console.warn('[tasker/executor]', kind, executor, e instanceof Error ? e.message : e); return -1; });
    if (ok < 0) return; // сбой — повторим следующим тиком
    sent++;
    await journal(kind, today, executor, kind === 'today_list' ? ['0'] : list.map(r => r.id));
  };

  try {
    // 1) Утренний список «сегодня с кем работа».
    const todayRows = await rows(
      `((CASE WHEN t.training_event_id IS NOT NULL THEN ev.start_at ELSE t.slot_start END) AT TIME ZONE 'Europe/Moscow')::date = $1::date
       AND NOT EXISTS (SELECT 1 FROM tasker_executor_notices n WHERE n.task_id = 0 AND n.kind = 'today_list' AND n.day = $1::date
                         AND n.executor_bitrix_id = t.executor_bitrix_id)`, [today]);
    for (const [ex, list] of byExecutor(todayRows)) await send('today_list', ex, list, true);

    // 2) «Когда возьмёте в работу?» — «Практика» без времени, поставлена 1–3 дня назад, ещё не спрашивали.
    const unplanned = await rows(
      `COALESCE(t.kind, 'practice') = 'practice' AND t.slot_start IS NULL AND t.training_event_id IS NULL AND t.session_id IS NULL
       AND (t.created_at AT TIME ZONE 'Europe/Moscow')::date BETWEEN $1::date - 3 AND $1::date - 1
       AND NOT EXISTS (SELECT 1 FROM tasker_executor_notices n WHERE n.task_id = t.id AND n.kind = 'unplanned')`, [today]);
    for (const [ex, list] of byExecutor(unplanned)) await send('unplanned', ex, list);

    // 3) Срок сегодня, не закрыта — с 15:00.
    if (hour >= 15) {
      const due = await rows(
        `(t.deadline AT TIME ZONE 'Europe/Moscow')::date = $1::date
         AND NOT EXISTS (SELECT 1 FROM tasker_executor_notices n WHERE n.task_id = t.id AND n.kind = 'due_today' AND n.day = $1::date)`, [today]);
      for (const [ex, list] of byExecutor(due)) {
        const { open, held, events } = splitDue(list);
        await send('due_today', ex, open);
        await send('due_today', ex, held, false, heldMessage(events, appBaseUrl()));
      }
    }
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === '42P01' || code === '42703') return null; // 305 ещё не накачена
    throw e;
  }
  return { sent };
}

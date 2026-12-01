// Фоновая задача опросов после собраний (instrumentation.ts → scheduleMeetingPolls, ключ meetingPolls в
// BACKGROUND_JOBS_ALLOW). Тик раз в 2 минуты, один исполнитель на кластер (advisory lock):
//  1) закрыть опросы прошлых дней и сегодняшние после 19:00 МСК: кто не ответил ни на что — «не ответил», кто начал и
//     бросил — «частично» (его кнопочные ответы идут в рейтинг). Больше не трогаем;
//  2) дальше — только будни 09–19 МСК и включённая функция бота tasker_meeting_polls;
//  3) отбор вхождений: собрание с шаблоном, вхождение сегодня, не отменено (серия / tasker_meeting_exceptions), начало не
//     раньше включения шаблона (без опросов задним числом), прошло «конец + задержка шаблона», опроса ещё нет →
//     опрос + выбор респондентов (случайные из участников-менеджеров, без организатора, РОПов, директоров и тренера,
//     приоритет — кого давно не спрашивали);
//  4) очередь: один человек — один активный опрос; следующий стартует, когда закончен предыдущий;
//  5) одно напоминание через 2 часа, если не начал / не закончил.
// Организатору ничего не пишем (решение владельца 01.12). Нет таблиц 307 — тик молча ничего не делает.
import 'server-only';
import { systemDb } from '@/lib/db/clients';
import { channelEnabled, sendBitrixBotMessage } from '@/lib/bitrix/notify';
import { loadSettings } from '../../engine/config';
import { MEETING_SELECT, participantsOf, seriesOf, type MeetingRow } from '../engine/store';
import { expandDates, occurrenceStart } from '../engine/recurrence';
import { isPollSchemaMissing } from './store';
import { POLL_CHANNEL, sendCurrentQuestion } from './bot';
import { REMIND_AFTER_MS, WORK_TO_HOUR, isWorkTime, mskParts, pickRespondents, pollDueAt } from './template';
import type { PollQuestion } from './types';

type PollMeetingRow = MeetingRow & {
  poll_template_id: string | null; poll_enabled_at: Date | null;
  t_title: string; t_respondents: number; t_delay_min: number; t_questions: PollQuestion[];
};

/** Кого не опрашиваем: РОПы и директора (оргструктура + роли) и тренер; кто «менеджер-продавец» (если список известен). */
async function loadRoles(): Promise<{ exclude: Set<string>; mops: Set<string> | null }> {
  const exclude = new Set<string>();
  let mops: Set<string> | null = null;
  try {
    const { loadMonitoredPeople } = await import('@/features/big-brother/engine/daily/people');
    const people = await loadMonitoredPeople();
    for (const p of people) if (p.role === 'rop' || p.role === 'director') exclude.add(p.id);
    const m = new Set(people.filter(p => p.role === 'mop').map(p => p.id));
    if (m.size) mops = m;
  } catch (e) {
    console.warn('[meeting-polls] роли не прочитались — исключаю только организатора и тренера:', e instanceof Error ? e.message : e);
  }
  const s = await loadSettings().catch(() => null);
  if (s?.trainerId) exclude.add(s.trainerId);
  return { exclude, mops };
}

/** Закрыть то, что не успели к концу рабочего дня. */
async function closeStale(now: number): Promise<number> {
  const { date, hour } = mskParts(now);
  const r = await systemDb().query(
    `UPDATE tasker_meeting_poll_respondents r
        SET status = CASE WHEN EXISTS (SELECT 1 FROM tasker_meeting_poll_answers a WHERE a.respondent_id = r.id) THEN 'partial' ELSE 'no_answer' END,
            finished_at = now()
       FROM tasker_meeting_polls p
      WHERE p.id = r.poll_id AND r.status IN ('queued', 'active')
        AND (p.occ_date < $1::date OR (p.occ_date = $1::date AND $2::int >= $3::int))`,
    [date, hour, WORK_TO_HOUR]);
  return r.rowCount ?? 0;
}

/** Создать опросы по вхождениям, которым пора. */
async function createDuePolls(now: number): Promise<number> {
  const today = mskParts(now).date;
  const rows = await systemDb().query<PollMeetingRow>(
    `${MEETING_SELECT.replace('FROM tasker_meetings m', `, t.title AS t_title, t.respondents AS t_respondents, t.delay_min AS t_delay_min,
            t.questions AS t_questions
       FROM tasker_meetings m JOIN tasker_poll_templates t ON t.id = m.poll_template_id AND t.active`)}
      WHERE m.cancelled_at IS NULL AND m.poll_template_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM tasker_meeting_polls p WHERE p.meeting_id = m.id AND p.occ_date = $1::date)`, [today]);
  if (!rows.rows.length) return 0;
  let roles: Awaited<ReturnType<typeof loadRoles>> | null = null;
  let created = 0;
  for (const m of rows.rows) {
    if (!expandDates(seriesOf(m), today, today).length) continue;
    if ((m.cancelled_dates ?? []).includes(today)) continue;
    const start = occurrenceStart(today, m.start_time);
    if (m.poll_enabled_at && Date.parse(start) < new Date(m.poll_enabled_at).getTime()) continue; // без задним числом
    const due = pollDueAt(start, m.duration_min, m.t_delay_min);
    if (due > now) continue;
    if (mskParts(due).hour >= WORK_TO_HOUR || mskParts(due).date !== today) continue; // после рабочего дня — не спрашиваем
    roles ??= await loadRoles();
    const participants = await participantsOf(m);
    const ids = participants.map(p => String(p.id));
    const last = ids.length ? await systemDb().query<{ bitrix_id: string; last: string }>(
      `SELECT bitrix_id, max(created_at)::text AS last FROM tasker_meeting_poll_respondents WHERE bitrix_id = ANY($1::text[]) GROUP BY 1`, [ids]) : { rows: [] };
    const exclude = new Set(roles.exclude);
    exclude.add(String(m.organizer_bitrix_id));
    const picked = pickRespondents({
      candidates: ids, exclude, onlyFrom: roles.mops, lastAsked: new Map(last.rows.map(x => [x.bitrix_id, x.last])), n: m.t_respondents,
    });
    const candidates = ids.filter(id => !exclude.has(id) && (!roles!.mops || roles!.mops.has(id))).length;
    const client = await systemDb().connect();
    try {
      await client.query('BEGIN');
      const p = await client.query<{ id: string }>(
        `INSERT INTO tasker_meeting_polls (meeting_id, occ_date, template_id, template_title, questions, meeting_title, organizer_bitrix_id,
                occ_start, duration_min, candidates)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10) ON CONFLICT (meeting_id, occ_date) DO NOTHING RETURNING id`,
        [m.id, today, m.poll_template_id, m.t_title, JSON.stringify(m.t_questions), m.title, m.organizer_bitrix_id, start, m.duration_min, candidates]);
      if (p.rows[0]) {
        const names = new Map(participants.map(x => [String(x.id), x.name]));
        for (const id of picked) {
          await client.query(
            `INSERT INTO tasker_meeting_poll_respondents (poll_id, bitrix_id, name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
            [p.rows[0].id, id, names.get(id) ?? null]);
        }
        created++;
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      console.warn(`[meeting-polls] опрос собрания ${m.id} не создан:`, e instanceof Error ? e.message : e);
    } finally {
      client.release();
    }
  }
  return created;
}

/**
 * Запустить ждущие опросы (сегодняшние): у человека нет активного — первый вопрос. onlyFor — после завершения опроса
 * этим человеком (из bot.ts). Вне рабочего времени / при выключенной функции — ничего.
 */
export async function activateQueued(now: number, onlyFor?: string): Promise<number> {
  if (!isWorkTime(now)) return 0;
  if (!(await channelEnabled(POLL_CHANNEL).catch(() => false))) return 0;
  const today = mskParts(now).date;
  const q = await systemDb().query<{ id: string; bitrix_id: string }>(
    `SELECT r.id, r.bitrix_id FROM tasker_meeting_poll_respondents r JOIN tasker_meeting_polls p ON p.id = r.poll_id
      WHERE r.status = 'queued' AND p.occ_date = $1::date ${onlyFor ? 'AND r.bitrix_id = $2' : ''}
        AND NOT EXISTS (SELECT 1 FROM tasker_meeting_poll_respondents a WHERE a.bitrix_id = r.bitrix_id AND a.status = 'active')
      ORDER BY p.occ_start, r.id`, onlyFor ? [today, onlyFor] : [today]);
  const seen = new Set<string>();
  let started = 0;
  for (const r of q.rows) {
    if (seen.has(r.bitrix_id)) continue;
    seen.add(r.bitrix_id);
    try {
      const up = await systemDb().query(
        `UPDATE tasker_meeting_poll_respondents SET status = 'active', sent_at = now(), q_index = 0 WHERE id = $1 AND status = 'queued'`, [r.id]);
      if (!up.rowCount) continue;
    } catch (e) {
      if ((e as { code?: string }).code === '23505') continue; // уже есть активный (гонка) — подождёт
      throw e;
    }
    const msg = await sendCurrentQuestion(Number(r.id)).catch(e => { console.warn('[meeting-polls] вопрос не ушёл:', e instanceof Error ? e.message : e); return 0; });
    if (!msg) {
      // Не ушло — вернуть в очередь, повторим следующим тиком.
      await systemDb().query(`UPDATE tasker_meeting_poll_respondents SET status = 'queued', sent_at = NULL WHERE id = $1 AND status = 'active'`, [r.id]);
      continue;
    }
    started++;
  }
  return started;
}

/** Одно напоминание через 2 часа после первого вопроса, если опрос не закончен. */
async function remind(now: number): Promise<number> {
  const today = mskParts(now).date;
  const r = await systemDb().query<{ id: string; bitrix_id: string; poll_id: string; meeting_title: string }>(
    `SELECT r.id, r.bitrix_id, r.poll_id, p.meeting_title FROM tasker_meeting_poll_respondents r JOIN tasker_meeting_polls p ON p.id = r.poll_id
      WHERE r.status = 'active' AND r.reminded_at IS NULL AND r.sent_at <= $1 AND p.occ_date = $2::date`,
    [new Date(now - REMIND_AFTER_MS).toISOString(), today]);
  let sent = 0;
  for (const x of r.rows) {
    // Сначала отметка: даже при сбое отправки второго напоминания не будет («1 напоминание, потом не трогаем»).
    const up = await systemDb().query(`UPDATE tasker_meeting_poll_respondents SET reminded_at = now() WHERE id = $1 AND reminded_at IS NULL`, [x.id]);
    if (!up.rowCount) continue;
    const ok = await sendBitrixBotMessage(x.bitrix_id,
      `⏰ Напоминаю про короткий опрос о собрании «${x.meeting_title}» — ответьте, пожалуйста, на вопрос выше. Это займёт минуту.`,
      undefined, POLL_CHANNEL, { kind: 'tasker_meeting_poll_remind', entityType: 'tasker_meeting_poll', entityId: x.poll_id })
      .catch(() => 0);
    if (ok) sent++;
  }
  return sent;
}

let running = false;

export async function meetingPollsTick(now = Date.now()): Promise<{ closed: number; created: number; started: number; reminded: number } | null> {
  if (running) return null;
  running = true;
  const client = await systemDb().connect();
  try {
    const lock = await client.query<{ ok: boolean }>(`SELECT pg_try_advisory_lock(hashtext('meeting_polls_job')) AS ok`);
    if (!lock.rows[0]?.ok) return null;
    try {
      const closed = await closeStale(now);
      if (!isWorkTime(now) || !(await channelEnabled(POLL_CHANNEL).catch(() => false))) return { closed, created: 0, started: 0, reminded: 0 };
      const created = await createDuePolls(now);
      const started = await activateQueued(now);
      const reminded = await remind(now);
      return { closed, created, started, reminded };
    } finally {
      await client.query(`SELECT pg_advisory_unlock(hashtext('meeting_polls_job'))`).catch(() => {});
    }
  } catch (e) {
    if (isPollSchemaMissing(e)) return null;
    throw e;
  } finally {
    client.release();
    running = false;
  }
}

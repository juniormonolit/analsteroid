// «Висяки по РОПам», п.6–7 (владелец 01.12, «до кучи»): обучения и задачи с результатами за период — день / 7 / 30 дней
// (те же окна, что у аналитики канбана повторки, periodBounds). Списки по менеджерам; фильтр по структуре — на клиенте.
//  6. Обучения — записи менеджеров на занятия периода (Задачник: tasker_training_enrollments.attended): был / не был /
//     не отмечено / предстоит.
//  7. Канбан больших чеков — задачи, созданные в периоде (снимок доски loadSnapshot: закрытые держит 30 дней), исход —
//     isSold / isLost (аналитика канбана); сумма — cardAmount.
//     Канбан повторных — задачи проекта 118 периода (fetchKanbanResults — «Результат» аналитики повторки): продано (+сумма),
//     брак (repeat_kanban_reviews.decision='brak'), в работе; перепоставленные не считаются (как в аналитике).
//     Задачник: тесты (tasker_test_assignments, назначены в периоде: сдан / не сдан / просрочен / в работе) и задачи
//     тренера/РОПа «Теория»/«Практика» (tasker_tasks, созданы в периоде: выполнено / просрочено / в работе).
// Нагрузка: system — одно соединение READ ONLY, statement_timeout 20 с, последовательно; повторка и доска больших — их
// собственные расчёты (кэш Redis / свои запросы), всё под serial(); результат — кэш 3 мин на период.
import { systemDb } from '@/lib/db/clients';
import { loadSnapshot } from '@/features/big-deals-kanban/engine/load';
import { isLost, isSold } from '@/features/big-deals-kanban/engine/analytics';
import { cardAmount } from '@/features/big-deals-kanban/engine/filters';
import { fetchKanbanResults } from '@/features/repeat-kanban/engine/results';
import { REPEAT_PROJECT_GROUP_ID } from '@/features/repeat-kanban/engine/config';
import { periodBounds } from '@/features/repeat-kanban/engine/saLookups';
import { OPEN_TASK_SQL } from '@/features/tasker/engine/repo';
import { taskUrl } from './config';
import { loadOrg, ropOf, serial, withStaleDb, type Q } from './stale';
import { getAllRopAndDirectorIds } from '@/lib/org/callControlScope';
import { mskDateOf } from './staleRules';
import type { RItem, RPeriod, ResultsReport } from './resultsShared';

export * from './resultsShared';

/** system: одно соединение, только чтение, таймаут — как у withStaleDb (там analytics). */
async function withSysDb<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  const client = await systemDb().connect();
  try {
    await client.query('BEGIN READ ONLY');
    await client.query(`SET LOCAL statement_timeout = '20s'`);
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => null);
    throw e;
  } finally {
    client.release();
  }
}

export const R_TRAININGS_SQL = `SELECT en.event_id::text AS id, e.title, e.start_at AS at, en.manager_bitrix_user_id AS mid, en.attended
       FROM tasker_training_enrollments en JOIN tasker_training_events e ON e.id = en.event_id
      WHERE e.cancelled_at IS NULL AND e.start_at >= $1::timestamptz AND e.start_at < $2::timestamptz`;

export const R_TESTS_SQL = `SELECT a.id::text AS id, t.title, a.assigned_at AS at, a.due_at, a.manager_bitrix_user_id AS mid,
            la.passed, la.submitted_at,
            EXISTS (SELECT 1 FROM tasker_test_attempts x WHERE x.assignment_id = a.id AND x.submitted_at IS NULL) AS started
       FROM tasker_test_assignments a
       JOIN tasker_tests t ON t.id = a.test_id
       LEFT JOIN LATERAL (SELECT passed, submitted_at FROM tasker_test_attempts
                           WHERE assignment_id = a.id AND submitted_at IS NOT NULL ORDER BY submitted_at DESC LIMIT 1) la ON true
      WHERE a.cancelled_at IS NULL AND a.assigned_at >= $1::timestamptz AND a.assigned_at < $2::timestamptz`;

export const R_TRAINER_TASKS_SQL = `SELECT t.id::text AS id, t.title, t.created_at AS at, t.deadline, t.manager_bitrix_id AS mid, t.kind,
            t.bitrix_task_id::text AS bx, (${OPEN_TASK_SQL}) AS open
       FROM tasker_tasks t
      WHERE t.cancelled_at IS NULL AND t.kind IN ('theory', 'practice')
        AND t.created_at >= $1::timestamptz AND t.created_at < $2::timestamptz`;

const ORIGIN = (process.env.APP_BASE_URL || 'https://monolitika.mlt-it.ru').replace(/\/$/, '');

export function buildResults(period: RPeriod, now = Date.now()): Promise<ResultsReport> {
  return serial(() => buildNow(period, now));
}

async function buildNow(period: RPeriod, now: number): Promise<ResultsReport> {
  const t0 = Date.now();
  const today = mskDateOf(now);
  const { fromDate, from } = periodBounds(today, period);
  const fromIso = new Date(from).toISOString();
  const toIso = new Date(now).toISOString();
  const warnings: string[] = [];

  const sys = await withSysDb(async q => {
    const tr = (await q.query<{ id: string; title: string; at: string; mid: string; attended: boolean | null }>(R_TRAININGS_SQL, [fromIso, toIso])).rows;
    // Предстоящие занятия периода «сегодня» (до конца дня) — тоже назначены.
    const trAhead = period === 'day'
      ? (await q.query<{ id: string; title: string; at: string; mid: string; attended: boolean | null }>(R_TRAININGS_SQL,
        [toIso, new Date(Date.parse(`${today}T00:00:00+03:00`) + 86_400_000).toISOString()])).rows
      : [];
    const tests = (await q.query<{ id: string; title: string; at: string; due_at: string; mid: string; passed: boolean | null; submitted_at: string | null; started: boolean }>(
      R_TESTS_SQL, [fromIso, toIso])).rows;
    const tasks = (await q.query<{ id: string; title: string; at: string; deadline: string; mid: string; kind: string; bx: string | null; open: boolean }>(
      R_TRAINER_TASKS_SQL, [fromIso, toIso])).rows;
    return { tr: [...tr, ...trAhead], tests, tasks };
  });

  const trainings: RItem[] = sys.tr.map(r => ({
    id: `${r.id}:${r.mid}`, title: r.title, managerId: r.mid, at: new Date(r.at).toISOString(), amount: 0, url: `${ORIGIN}/tasker`,
    outcome: r.attended === true ? 'attended' : r.attended === false ? 'missed' : new Date(r.at).getTime() > now ? 'upcoming' : 'unmarked',
  }));
  const tests: RItem[] = sys.tests.map(r => ({
    id: r.id, title: r.title, managerId: r.mid, at: new Date(r.at).toISOString(), amount: 0, url: `${ORIGIN}/tasker`,
    outcome: r.submitted_at ? (r.passed ? 'passed' : 'failed') : new Date(r.due_at).getTime() < now ? 'overdue' : 'open',
  }));
  const trainerTasks: RItem[] = sys.tasks.map(r => ({
    id: r.id, title: `${r.kind === 'theory' ? 'Теория' : 'Практика'}: ${r.title}`, managerId: r.mid, at: new Date(r.at).toISOString(),
    amount: 0, url: r.bx ? taskUrl(null, Number(r.bx)) : `${ORIGIN}/tasker`,
    outcome: !r.open ? 'done' : new Date(r.deadline).getTime() < now ? 'overdue' : 'open',
  }));

  // Канбан больших чеков — снимок доски (кэш Redis; закрытые за 30 дней — периоду «30 дней» хватает).
  let big: RItem[] = [];
  try {
    const snap = await loadSnapshot();
    const seen = new Set<number>();
    big = snap.cards.filter(c => {
      if (seen.has(c.id) || mskDateOf(Date.parse(c.createdAt)) < fromDate) return false;
      seen.add(c.id); return true;
    }).map(c => ({
      id: String(c.id), title: c.deal?.title?.trim() || c.title, managerId: c.responsible?.id ?? '', at: c.createdAt,
      amount: cardAmount(c), url: c.url, outcome: isSold(c) ? 'sold' : isLost(c) ? 'lost' : 'open',
    }));
  } catch (e) {
    warnings.push('Канбан больших чеков: снимок доски не загрузился');
    console.warn('[rop-results] big:', e instanceof Error ? e.message : e);
  }

  // Канбан повторных — «Результат» аналитики повторки + брак из разборов.
  let repeat: RItem[] = [];
  try {
    const res = await fetchKanbanResults({ date: today, period, managerIds: null });
    const tasks = res.tasks.filter(t => !t.superseded && mskDateOf(Date.parse(t.createdAt)) >= fromDate);
    const dealIds = [...new Set(tasks.map(t => t.dealId).filter((d): d is number => !!d))];
    const brak = new Set<number>();
    if (dealIds.length) {
      const r = await withSysDb(q => q.query<{ deal_id: string }>(
        `SELECT deal_id::text FROM repeat_kanban_reviews WHERE decision = 'brak' AND deal_id = ANY($1::bigint[])`, [dealIds]));
      r.rows.forEach(x => brak.add(Number(x.deal_id)));
    }
    repeat = tasks.map(t => ({
      id: String(t.taskId), title: `Задача повторки ${t.taskId}`, managerId: t.managerId ?? '', at: t.createdAt,
      amount: t.soldAt ? t.soldAmount ?? 0 : 0, url: taskUrl(REPEAT_PROJECT_GROUP_ID, t.taskId),
      outcome: t.soldAt ? 'sold' : t.dealId && brak.has(t.dealId) ? 'brak' : 'open',
    }));
  } catch (e) {
    warnings.push('Канбан повторных: «Результат» не посчитался');
    console.warn('[rop-results] repeat:', e instanceof Error ? e.message : e);
  }

  // Имена и РОП — для подписей и фильтра по РОПу (в этих списках бывают менеджеры, которых нет среди висяков).
  const leaders = await getAllRopAndDirectorIds();
  const org = await withStaleDb(q => loadOrg(q));
  const people: ResultsReport['people'] = {};
  for (const x of [...trainings, ...tests, ...trainerTasks, ...big, ...repeat]) {
    if (people[x.managerId]) continue;
    const { ropId } = ropOf(x.managerId, org, leaders.ropIds);
    people[x.managerId] = { name: org.get(x.managerId)?.name ?? (x.managerId ? `#${x.managerId}` : '—'), ropId };
  }
  console.log(`[rop-results] ${period}: ${Date.now() - t0} мс`);
  return { period, fromDate, toDate: today, generatedAt: new Date(now).toISOString(), trainings, tests, trainerTasks, big, repeat, warnings, people };
}

const memo = new Map<RPeriod, { at: number; r: ResultsReport }>();
const inflight = new Map<RPeriod, Promise<ResultsReport>>();
const errAt = new Map<RPeriod, number>();

/** Кэш 3 мин на период, без дублей идущего расчёта, после ошибки — 2 мин паузы. */
export function getResultsCached(period: RPeriod): Promise<ResultsReport> {
  const t = Date.now();
  const m = memo.get(period);
  if (m && t - m.at < 3 * 60_000) return Promise.resolve(m.r);
  const running = inflight.get(period);
  if (running) return running;
  if (t - (errAt.get(period) ?? 0) < 2 * 60_000) return m ? Promise.resolve(m.r) : Promise.reject(new Error('Расчёт недавно упал — повторите через пару минут'));
  const p = buildResults(period)
    .then(r => { memo.set(period, { at: Date.now(), r }); return r; })
    .catch(e => { errAt.set(period, Date.now()); throw e; })
    .finally(() => inflight.delete(period));
  inflight.set(period, p);
  return p;
}

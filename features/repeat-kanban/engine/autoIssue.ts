// Автопостановка задач повторки (ТЗ 07.12, п. 10; пилот — отдел Осипова). Зовёт джоб очереди
// (queue.ts::runQueueIssue) после выдачи позиций РОПа, в рабочие часы МСК.
//
// Отдел с включённым правилом: каждому активному менеджеру (rop_bitrix_user_id = РОП отдела), у кого
// мало работы — сделок с делами на сегодня меньше minToday (by = 'today', собрание 23.12) или активных задач
// повторки меньше minTasks (by = 'tasks') — очередь РОПа пуста и сегодня выдано меньше dailyLimit, ставится
// ОДНА задача за прогон по «самому сладкому» заказчику его пула (autoIssueRule.ts::pickSweetest).
// Путь постановки — тот же, что у очереди: строка repeat_task_queue (source='auto', постановщик — РОП)
// → issueItem → createRepeatTask (сделка в повторной воронке + задача + дело «Позвонить»). Так автозадача
// попадает в общий дневной счётчик, во вкладку «Очередь» РОПа (выданные) и в журнал канбана.
//
// Защиты: не больше dailyLimit в день на менеджера (вместе с очередью), не больше budget за прогон;
// только заказчики самого менеджера, только из пула (нет открытой сделки/задачи/позиции в очереди);
// заказчики, по которым из канбана ставили задачу за 7 дней, пропускаются (синк sa мог не довезти сделку);
// задачи, поставленные за сутки и ещё не видные в sa, считаются в нагрузку (иначе джоб через 2 минуты
// поставил бы следующую). Журнал: событие auto_issue (почему: нагрузка, минимум, score) + обычное
// deal_task_created/task_created с via='auto'.
import { analyticsDb, systemDb } from '@/lib/db/clients';
import { fetchManagerLoad } from './board';
import { fetchDueToday } from './dueToday';
import { REPEAT_PROJECT_GROUP_ID } from './config';
import { AUTO_DEADLINE_RULE, autoIssueBlock, autoIssueNote, pickSweetest, type AutoIssueDept } from './autoIssueRule';
import { notWorkingCheck } from './orphans';
import { isHumanName } from './orphansShared';
import { boardCardsOf, fetchQueueItem, issueItem, logQueue } from './queue';

/** Менеджер без подходящего заказчика — не пересобираем его доску каждые 2 минуты. */
const EMPTY_COOLDOWN_MS = 30 * 60_000;
const emptyUntil = new Map<string, number>();

const TASK_EVENTS = ['deal_task_created', 'deal_returned_from_reject', 'task_created'];

export interface AutoRunResult { issued: number; failed: number }

/** Менеджеры отделов: id менеджера → { РОП, имя, активен }. Исключены сам РОП, другие РОПы, что числятся под ним, и пустые
 *  аккаунты без человека («manager2908» — в оргструктуре они активны: в отделе Коваленко таких 41 из 63). */
async function deptManagers(ropIds: string[]): Promise<Map<string, { ropId: string; name: string; active: boolean }>> {
  const r = await analyticsDb().query<{ id: string; rop: string; name: string; active: boolean; is_rop: boolean }>(
    `SELECT DISTINCT ON (manager_bitrix_user_id) manager_bitrix_user_id::text AS id, rop_bitrix_user_id::text AS rop,
            manager_name AS name, coalesce(is_active, false) AS active,
            manager_bitrix_user_id IN (SELECT rop_bitrix_user_id FROM sa.org_resolved_hierarchy WHERE rop_bitrix_user_id IS NOT NULL) AS is_rop
       FROM sa.org_resolved_hierarchy
      WHERE rop_bitrix_user_id::text = ANY($1::text[]) AND manager_bitrix_user_id IS NOT NULL
      ORDER BY manager_bitrix_user_id, is_active DESC NULLS LAST`, [ropIds],
  );
  return new Map(r.rows.filter(x => x.id !== x.rop && !x.is_rop && isHumanName(x.name)).map(x => [x.id, { ropId: x.rop, name: x.name, active: x.active }]));
}

/** Задачи, поставленные из канбана за сутки, которых ещё нет в sa.bitrix_task_current, — по менеджерам. */
async function pendingIssued(mgrIds: string[]): Promise<Map<string, number>> {
  const ev = await systemDb().query<{ m: string; t: string }>(
    `SELECT DISTINCT manager_id AS m, task_id::text AS t FROM repeat_kanban_events
      WHERE ts > now() - interval '1 day' AND task_id IS NOT NULL AND event_type = ANY($2::text[]) AND manager_id = ANY($1::text[])`,
    [mgrIds, TASK_EVENTS],
  );
  if (!ev.rows.length) return new Map();
  const seen = await analyticsDb().query<{ id: string }>(
    `SELECT task_id::text AS id FROM sa.bitrix_task_current WHERE group_id = $2 AND task_id::text = ANY($1::text[])`,
    [ev.rows.map(x => x.t), REPEAT_PROJECT_GROUP_ID],
  ).then(r => new Set(r.rows.map(x => x.id)));
  const out = new Map<string, number>();
  for (const x of ev.rows) if (!seen.has(x.t)) out.set(x.m, (out.get(x.m) ?? 0) + 1);
  return out;
}

/** Заказчики, по которым из канбана ставили задачу за 7 дней (руками, из очереди, автопостановкой). */
async function recentlyTasked(mgrIds: string[]): Promise<Set<string>> {
  const r = await systemDb().query<{ k: string }>(
    `SELECT client_key AS k FROM repeat_kanban_events
      WHERE ts > now() - interval '7 days' AND client_key IS NOT NULL AND event_type = ANY($2::text[]) AND manager_id = ANY($1::text[])
     UNION
     SELECT client_key FROM repeat_task_queue WHERE status IN ('issuing', 'issued', 'failed') AND updated_at > now() - interval '7 days' AND manager_id = ANY($1::text[])`,
    [mgrIds, [...TASK_EVENTS, 'auto_issue']],
  );
  return new Set(r.rows.map(x => x.k));
}

async function issuedToday(mgrIds: string[]): Promise<Map<string, number>> {
  const r = await systemDb().query<{ m: string; n: string }>(
    `SELECT manager_id AS m, count(*)::text AS n FROM repeat_task_queue
      WHERE status IN ('issuing', 'issued') AND issued_at IS NOT NULL
        AND issued_at >= date_trunc('day', now() AT TIME ZONE 'Europe/Moscow') AT TIME ZONE 'Europe/Moscow'
        AND manager_id = ANY($1::text[]) GROUP BY 1`, [mgrIds],
  );
  return new Map(r.rows.map(x => [x.m, Number(x.n)]));
}

export async function runAutoIssue(opts: { depts: AutoIssueDept[]; readyQueue: ReadonlySet<string>; budget: number }): Promise<AutoRunResult> {
  const res: AutoRunResult = { issued: 0, failed: 0 };
  if (!opts.depts.length || opts.budget <= 0) return res;
  const deptOf = new Map(opts.depts.map(d => [d.ropId, d]));
  const mgrs = await deptManagers([...deptOf.keys()]);
  const ids = [...mgrs.keys()];
  if (!ids.length) return res;
  const todayIds = ids.filter(id => deptOf.get(mgrs.get(id)!.ropId)?.by === 'today');
  const [load, pending, today, recent, due] = await Promise.all([fetchManagerLoad(ids), pendingIssued(ids), issuedToday(ids), recentlyTasked(ids), fetchDueToday(todayIds)]);
  const now = Date.now();

  // Сначала самые «пустые» менеджеры — если бюджета прогона не хватит на всех.
  const order = ids.sort((a, b) => ((load[a] ?? 0) + (pending.get(a) ?? 0)) - ((load[b] ?? 0) + (pending.get(b) ?? 0)) || a.localeCompare(b));
  const stateOf = (mid: string) => {
    const m = mgrs.get(mid)!;
    return { load: load[mid] ?? 0, dueToday: due ? due.get(mid) ?? 0 : null, pendingIssued: pending.get(mid) ?? 0, issuedToday: today.get(mid) ?? 0, hasReadyQueue: opts.readyQueue.has(mid), inactive: !m.active };
  };
  const ready = order.filter(mid => !autoIssueBlock(stateOf(mid), deptOf.get(mgrs.get(mid)!.ropId)!) && (emptyUntil.get(mid) ?? 0) <= now);
  if (!ready.length) return res;
  // Оргструктура уволенных не снимает — задачу ушедшему не ставим (Увольнятор и живой Битрикс).
  const gone = await notWorkingCheck(ready);
  for (const mid of ready) {
    if (gone(mid)) continue;
    if (res.issued >= opts.budget) break;
    const m = mgrs.get(mid)!;
    const dept = deptOf.get(m.ropId)!;
    const state = stateOf(mid);

    const cards = await boardCardsOf(mid, m.name).catch(e => { console.warn('[repeat-auto] доска менеджера', mid, e instanceof Error ? e.message : e); return null; });
    if (!cards) continue;
    const pick = pickSweetest(cards.values(), recent);
    if (!pick) { emptyUntil.set(mid, now + EMPTY_COOLDOWN_MS); continue; }

    const note = autoIssueNote(state, dept);
    const ins = await systemDb().query<{ id: string }>(
      `INSERT INTO repeat_task_queue (client_key, manager_id, queued_by, queued_by_name, template_id, comment, deadline_rule, deadline_time, source, score, score_at)
       VALUES ($1, $2, $3, 'Автопостановка', $4, $5, '${AUTO_DEADLINE_RULE}', '19:00', 'auto', $6, now())
       ON CONFLICT DO NOTHING RETURNING id::text`,
      [pick.card.clientKey, mid, dept.ropId, dept.templateId, note, pick.score],
    );
    if (!ins.rows[0]) continue; // заказчик уже в живой очереди (поставили между чтением доски и вставкой)
    const item = await fetchQueueItem(Number(ins.rows[0].id));
    if (!item) continue;
    await logQueue('auto_issue', item, { payload: {
      queueId: item.id, ropId: dept.ropId, by: dept.by, load: state.load, dueToday: dept.by === 'today' ? state.dueToday : null, pendingIssued: state.pendingIssued,
      minTasks: dept.minTasks, minToday: dept.minToday,
      issuedToday: state.issuedToday, dailyLimit: dept.dailyLimit, score: pick.score, column: pick.card.column,
    } });
    const r = await issueItem(item, pick.card);
    if (r.ok) {
      res.issued++;
      recent.add(pick.card.clientKey);
      console.log(`[repeat-auto] менеджер ${mid} (${m.name}): задача ${r.taskId} по ${pick.card.clientKey}, score ${pick.score}, было ${dept.by === 'today' ? `дел на сегодня ${state.dueToday}+${state.pendingIssued} < ${dept.minToday}` : `${state.load}+${state.pendingIssued} < ${dept.minTasks}`}`);
    } else {
      res.failed++;
      recent.add(pick.card.clientKey); // в этом прогоне по нему больше не пробуем
    }
  }
  return res;
}

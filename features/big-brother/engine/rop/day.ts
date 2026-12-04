// «Большой брат» → «День РОПа» (собрание 26.11, ТЗ tz/2026-11-26_big-brother.md, п. 1): что руководитель сделал за день —
// списком событий по времени, каждое со ссылкой на объект. Вторых источников нет — те же данные, что рейтинг и «Люди»:
//  - поставил — loadRopTasks (sources.ts: Задачник / канбан повторки / прямо в Битриксе в группах трёх сервисов, склейка
//    и правило «задачу канбана засчитываем нажавшему» — оттуда же); название, сделка и группа — sa.bitrix_task_current,
//    тип «Теория»/«Практика»/«Сделка» и тема — tasker_tasks;
//  - закрыл / проверил — sa.bitrix_task_current.closed_by (как task.close в activity_daily); «проверил» — закрыл задачу,
//    которую ставил сам, а исполнитель другой; приёмки и возвраты канбана повторки — repeat_kanban_events, канбана больших —
//    activity_events (mono_action section big_deals, entity_id = задача Битрикса). Закрытие той же задачи, уже видное в
//    канбане, второй раз не показывается;
//  - разборы — tasker_sessions (rop_bitrix_id, слот в дне) с менеджерами из задач сессии + «Практики» один на один (задача
//    без сессии со слотом в дне, поставил этот человек);
//  - звонки — va.calls (failed_at_stage IS NULL, #10823), одна строка: всего, дозвон > 20 с, минуты;
//  - прочие действия в канбанах повторки и больших — те же журналы.
// Собрание 30.11 (ТЗ tz/2026-11-30_big-brother.md, пп. 1–4):
//  - «поставил» включает «назначил исполнителя» в канбане больших (op reassign) — раз на задачу за день, и не второй раз,
//    если ту же задачу этот человек сегодня уже поставил (Осипов разбирает «Новые» назначением, а не созданием задачи).
//    С 01.12 так же — перенос карточки из «Новых» / нераспределённой с авто-назначением исполнителя (payload.from/to);
//    В повторке назначение = постановка задачи кнопкой канбана, она уже в loadRopTasks; manager_reassigned — смена
//    менеджера клиента, не постановка;
//  - комментарий и действие по одной задаче от одного человека в пределах 2 минут — одна строка, текст комментария
//    внутри (mergeComments). Комментарий без пары остаётся «прочим действием»;
//  - «прочие действия в канбанах» — только kind 'kanban' (уже посчитанное и склеенное туда не входит), разбивка —
//    summary.kanbanParts;
//  - у каждого события dealId — для вида «по сделкам»; сделки (название, сумма, стадия) — detail.deals из sa.deals.
// Собрание 03.12 (ТЗ tz/2026-12-03_big-brother.md):
//  - п. 1 «Поставил 19 в 09:01» — это робот Битрикса: задачи больших чеков он ставит пачкой от имени РОПа (постановщик = РОП).
//    Пакет «прямо в Битриксе» за секунды (robot.ts) — kind 'auto', в «поставил» не входит, итог «автозадачи N».
//    Настоящее действие РОПа по таким задачам — назначение исполнителя; прямо в Битриксе оно теперь видно из событий
//    ONTASKUPDATE (CHANGED_BY) — loadBitrixTransitions, правило «раз на задачу за день» то же, что у канбана;
//  - п. 2 «вернул 8» — возвраты прямо в Битриксе (disapprove 4 → в работу, renew закрытой) из тех же событий
//    (STATUS_CHANGED_BY); следы кнопок Монолитики отброшены. Исход приёмки в канбане больших — словами: accept «принял
//    ответ, работаем дальше», approve «принял и закрыл», complete и перенос в «Не продано» — kind 'task_lost' (брак);
//  - п. 3 регулярные собрания Задачника — kind 'gathering' («собрание, опрос: ответили 1 из 3»), не «разбор».
//  Склейка однотипных подряд (пакеты и повторы по одной задаче) — в UI, foldRuns (merge.ts): счётчики итога — по событиям.
// Сбой источника не роняет ответ: имя попадает в failed, остальное показывается.
import { analyticsDb, systemDb } from '@/lib/db/clients';
import { bitrixTaskUrl, portalBaseUrl } from '@/features/tasker/engine/config';
import { REPEAT_PROJECT_GROUP_ID } from '@/features/repeat-kanban/engine/config';
import { loadMonitoredPeople } from '../daily/people';
import { ROLE_LABEL } from '../daily/types';
import { dayBounds } from '../daily/time';
import {
  loadBitrixTransitions, loadRopTasks, loadTeams, REPEAT_ACCEPT_EVENTS, REPEAT_CREATE_EVENTS, serviceGroups, serviceOfGroup,
  type BxTransition,
} from './sources';
import { BIG_COLUMNS } from '@/features/big-deals-kanban/engine/config';
import { mergeComments, type Draft } from './merge';
import { MEETING_SELECT, seriesOf, type MeetingRow } from '@/features/tasker/meetings/engine/store';
import { expandDates, occurrenceStart } from '@/features/tasker/meetings/engine/recurrence';
import { loadPollViews, organizerPollStats } from '@/features/tasker/meetings/polls/store';
import type { MeetingPollView } from '@/features/tasker/meetings/polls/types';
import {
  SERVICE_LABEL, type RopDayDeal, type RopDayItem, type RopDayPerson, type RopDayResponse, type RopDaySummary, type RopService,
} from './types';

const zero = (): RopDaySummary => ({
  set: 0, training: 0, done: 0, accepted: 0, returned: 0, lost: 0, meetings: 0, meetingMin: 0,
  gatherings: 0, gatheringMin: 0, pollAnswered: 0, pollAsked: 0, auto: 0, kanban: 0, kanbanParts: [], calls: 0, callsReached: 0, callMin: 0,
});

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);
const dealUrl = (id: number | string) => `${portalBaseUrl()}/crm/deal/details/${id}/`;
const personDayUrl = (id: string, date: string) => `/big-brother/people?id=${id}&date=${date}`;

const KANBAN_LABEL: Record<string, string> = {
  task_rescheduled: 'перенёс срок задачи', task_comment_posted: 'комментарий к задаче', queue_added: 'добавил клиента в очередь',
  queue_removed: 'убрал клиента из очереди', manager_reassigned: 'переназначил менеджера', reject_reviewed: 'разобрал отказ',
  rejected_direct: 'отказ', hidden: 'скрыл карточку',
};
const BIG_OP_LABEL: Record<string, string> = {
  move: 'перенёс карточку', reassign: 'назначил исполнителя', participants: 'изменил участников', comment: 'комментарий',
  related_comment: 'комментарий', deadline: 'перенёс срок', renew: 'продлил задачу', note: 'заметка к карточке', mass_close: 'массово закрыл',
  accept: 'принял ответ', approve: 'принял и закрыл', complete: 'закрыл — не продано', return: 'вернул на доработку',
};
/** Исход приёмки в канбане больших — словами (собрание 03.12 п. 2: «утвердил — положительно, завершил — отрицательно?»). */
const BIG_ACCEPT_TITLE: Record<string, string> = {
  accept: 'Принял ответ — Большие чеки, работаем дальше (задача не закрыта)',
  approve: 'Принял и закрыл — Большие чеки',
};
const BIG_ACCEPT_OPS = new Set(['accept', 'approve']);
/** Колонки «Не продано»: перенос туда и complete — «закрыл — не продано / в брак». */
const LOST_COLUMNS = new Set(['lost_check', 'lost_done']);
const COLUMN_TITLE = new Map(BIG_COLUMNS.map(c => [c.key as string, c.title]));
const BIG_COMMENT_OPS = new Set(['comment', 'related_comment']); // note — заметка к карточке, не чат задачи
async function safe<T>(name: string, failed: string[], fallback: T, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    failed.push(name);
    if ((e as { code?: string })?.code !== '42P01') console.warn(`[big-brother rop/day] ${name}:`, e instanceof Error ? e.message : e);
    return fallback;
  }
}

interface BxInfo { title: string | null; deal_id: string | null; group_id: number | null; responsible_id: string | null; responsible_name: string | null }

/**
 * День руководителей ids (все — для списка; detailId — с событиями). Дата МСК.
 */
export async function buildRopDay(date: string, detailId: string | null, now = Date.now()): Promise<RopDayResponse> {
  const failed: string[] = [];
  const { from, to } = dayBounds(date, now);
  const fromIso = from.toISOString(), toIso = to.toISOString();

  const [teamsData, people] = await Promise.all([
    loadTeams(),
    loadMonitoredPeople().catch(() => []),
  ]);
  const { byId, teams } = teamsData;
  // Руководители: РОПы с командой + все РОПы / директора мониторинга; выбранный по ?id= — даже если не руководитель.
  const roleOf = new Map<string, string>();
  for (const p of people) if (p.role === 'rop' || p.role === 'director') roleOf.set(p.id, ROLE_LABEL[p.role]);
  for (const id of teams.keys()) if (!roleOf.has(id)) roleOf.set(id, ROLE_LABEL.rop);
  if (detailId && !roleOf.has(detailId)) {
    const p = people.find(x => x.id === detailId);
    roleOf.set(detailId, p ? ROLE_LABEL[p.role] : 'Сотрудник');
  }
  const ids = [...roleOf.keys()];
  const nameOf = (id: string | null | undefined) => {
    if (!id) return null;
    return byId.get(id)?.name ?? people.find(p => p.id === id)?.name ?? `#${id}`;
  };

  const sys = systemDb(), an = analyticsDb();
  const [act, closures, repeatEv, bigEv, sessions, solo, calls, bxMoves, groups] = await Promise.all([
    safe('задачи РОПов', failed, {
      tasks: [], autoTasks: [], repeatAccepted: new Map(), repeatReturned: new Map(), bigReturned: new Map(),
    } as Awaited<ReturnType<typeof loadRopTasks>>,
    () => loadRopTasks(ids, fromIso, toIso)),
    safe('sa.bitrix_task_current (закрытия)', failed, [] as {
      task_id: string; title: string | null; deal_id: string | null; group_id: number | null; created_by: string | null;
      responsible_id: string | null; responsible_name: string | null; closed_by: string; closed_at: Date;
    }[], () => an.query(
      `SELECT task_id::text, title, deal_id::text, group_id, created_by::text, responsible_id::text, responsible_name,
              closed_by::text, closed_at
         FROM sa.bitrix_task_current
        WHERE NOT is_deleted AND status = 5 AND closed_by = ANY($1::int[]) AND closed_at >= $2 AND closed_at < $3`,
      [ids.map(Number).filter(Number.isFinite), fromIso, toIso]).then(r => r.rows)),
    safe('repeat_kanban_events', failed, [] as {
      actor: string; event_type: string; ts: Date; manager_id: string | null; deal_id: string | null; task_id: string | null; client_key: string | null;
      comment: string | null;
    }[], () => sys.query(
      `SELECT actor_bitrix_id AS actor, event_type, ts, manager_id, deal_id::text, task_id::text, client_key,
              nullif(btrim(payload->>'comment'), '') AS comment
         FROM repeat_kanban_events
        WHERE actor_type = 'user' AND actor_bitrix_id = ANY($1::text[]) AND ts >= $2 AND ts < $3
        ORDER BY ts`, [ids, fromIso, toIso]).then(r => r.rows)),
    safe('activity_events (канбан больших)', failed, [] as {
      who: string; ts: Date; op: string | null; task_id: string | null; deal_id: string | null; text: string | null; to_id: string | null;
      from_col: string | null; to_col: string | null; unassigned: boolean | null;
    }[],
      () => sys.query(
        `SELECT bitrix_user_id AS who, ts, payload->>'op' AS op, entity_id AS task_id, deal_id::text,
                nullif(btrim(payload->>'text'), '') AS text, payload->>'to' AS to_id,
                payload->>'from' AS from_col, payload->>'column' AS to_col, (payload->>'unassigned')::boolean AS unassigned
           FROM activity_events
          WHERE kind = 'mono_action' AND section = 'big_deals' AND bitrix_user_id = ANY($1::text[]) AND ts >= $2 AND ts < $3
          ORDER BY ts`, [ids, fromIso, toIso]).then(r => r.rows)),
    safe('tasker_sessions', failed, [] as {
      id: string; rop: string; slot_start: Date; duration_min: number; held_at: Date | null; metric: string | null; managers: string[] | null;
    }[], () => sys.query(
      `SELECT s.id::text, s.rop_bitrix_id AS rop, s.slot_start, s.duration_min, s.held_at, m.label AS metric,
              (SELECT array_agg(DISTINCT coalesce(t.manager_name, t.manager_bitrix_id)) FROM tasker_tasks t
                WHERE t.session_id = s.id AND t.cancelled_at IS NULL) AS managers
         FROM tasker_sessions s LEFT JOIN tasker_metrics m ON m.id = s.metric_id
        WHERE s.rop_bitrix_id = ANY($1::text[]) AND s.slot_start >= $2 AND s.slot_start < $3
          AND EXISTS (SELECT 1 FROM tasker_tasks t WHERE t.session_id = s.id AND t.cancelled_at IS NULL)
        ORDER BY s.slot_start`, [ids, fromIso, toIso]).then(r => r.rows)),
    safe('tasker_tasks (практики)', failed, [] as {
      id: string; creator: string; slot_start: Date; slot_end: Date | null; duration_min: number; manager: string | null;
      title: string; bitrix_task_id: string | null; deal_id: string | null;
    }[], () => sys.query(
      `SELECT id::text, creator_bitrix_id AS creator, slot_start, slot_end, duration_min, coalesce(manager_name, manager_bitrix_id) AS manager,
              title, bitrix_task_id::text, deal_id::text
         FROM tasker_tasks
        WHERE cancelled_at IS NULL AND session_id IS NULL AND kind = 'practice' AND creator_bitrix_id = ANY($1::text[])
          AND slot_start >= $2 AND slot_start < $3`, [ids, fromIso, toIso]).then(r => r.rows)),
    safe('va.calls', failed, [] as { mid: string; n: number; reached: number; sec: number; first: Date }[], () => an.query(
      `SELECT c.manager_id::text AS mid, count(*)::int AS n,
              count(*) FILTER (WHERE c.direction::text = 'outbound' AND coalesce(c.duration_seconds, 0) > 20)::int AS reached,
              coalesce(sum(c.duration_seconds), 0)::int AS sec, min(c.called_at) AS first
         FROM va.calls c
        WHERE c.failed_at_stage IS NULL -- #10823: служебные строки n8n — не звонки
          AND c.called_at >= $2 AND c.called_at < $3 AND c.manager_id::text = ANY($1)
          AND NOT (c.direction::text <> 'outbound' AND coalesce(c.result::text, '') = 'missed')
        GROUP BY 1`, [ids, fromIso, toIso]).then(r => r.rows)),
    safe('события Битрикса (возвраты, назначения прямо в Битриксе)', failed, [] as BxTransition[],
      () => loadBitrixTransitions(ids, fromIso, toIso)),
    serviceGroups(),
  ]);

  // Подробности задач: название / сделка / группа из копии Битрикса, тип и тема — из Задачника.
  const bxIds = new Set<number>();
  for (const t of [...act.tasks, ...act.autoTasks]) if (t.bitrixTaskId) bxIds.add(t.bitrixTaskId);
  for (const e of repeatEv) if (e.task_id) bxIds.add(Number(e.task_id));
  for (const e of bigEv) if (e.task_id && /^\d+$/.test(e.task_id)) bxIds.add(Number(e.task_id));
  const taskerIds = act.tasks.filter(t => t.service === 'tasker').map(t => t.key.slice('tasker:'.length));
  const [bxInfo, taskerInfo] = await Promise.all([
    bxIds.size
      ? safe('sa.bitrix_task_current (названия)', failed, new Map<string, BxInfo>(), async () => {
        const r = await an.query<BxInfo & { task_id: string }>(
          `SELECT task_id::text, title, deal_id::text, group_id, responsible_id::text, responsible_name
             FROM sa.bitrix_task_current WHERE task_id = ANY($1::bigint[])`, [[...bxIds]]);
        return new Map(r.rows.map(x => [x.task_id, x]));
      })
      : Promise.resolve(new Map<string, BxInfo>()),
    taskerIds.length
      ? safe('tasker_tasks', failed, new Map<string, { kind: string; title: string; deal_id: string | null; metric: string | null; manager: string | null }>(), async () => {
        const r = await sys.query<{ id: string; kind: string; title: string; deal_id: string | null; metric: string | null; manager: string | null }>(
          `SELECT t.id::text, t.kind, t.title, t.deal_id::text, m.label AS metric, coalesce(t.manager_name, t.manager_bitrix_id) AS manager
             FROM tasker_tasks t LEFT JOIN tasker_metrics m ON m.id = t.metric_id WHERE t.id = ANY($1::bigint[])`, [taskerIds]);
        return new Map(r.rows.map(x => [x.id, x]));
      })
      : Promise.resolve(new Map()),
  ]);

  const taskLinks = (taskId: number | string | null | undefined, dealId: string | number | null | undefined, groupId?: number | null): RopDayItem['links'] => {
    const out: RopDayItem['links'] = [];
    if (taskId) out.push({ label: `задача ${taskId}`, href: bitrixTaskUrl(Number(taskId), groupId ?? bxInfo.get(String(taskId))?.group_id ?? null) });
    const d = dealId ?? (taskId ? bxInfo.get(String(taskId))?.deal_id : null);
    if (d) out.push({ label: `сделка ${d}`, href: dealUrl(d) });
    return out;
  };

  const items = new Map<string, Draft[]>(ids.map(id => [id, []]));
  const meetingMin = new Map<string, number>(); // ключ события → длительность разбора / собрания
  const pollCount = new Map<string, { answered: number; asked: number }>(); // ключ собрания → опрос после него
  const push = (id: string, it: Draft) => items.get(id)?.push(it);
  const dealOf = (taskId: string | number | null | undefined, dealId: string | number | null | undefined) =>
    (dealId != null ? String(dealId) : null) ?? (taskId != null ? bxInfo.get(String(taskId))?.deal_id ?? null : null);
  const strId = (v: string | number | null | undefined) => (v != null && v !== '' ? String(v) : null);
  // Кто какую задачу Битрикса сегодня уже «поставил» — назначение исполнителя той же задаче второй раз не считаем.
  const setTasks = new Set<string>();

  // Поставил / на обучение.
  for (const t of act.tasks) {
    const bx = t.bitrixTaskId ? bxInfo.get(String(t.bitrixTaskId)) : undefined;
    const tk = t.service === 'tasker' ? taskerInfo.get(t.key.slice('tasker:'.length)) : undefined;
    const training = tk?.kind === 'theory';
    const svc = SERVICE_LABEL[t.service];
    const kindLabel = tk ? ({ theory: 'Теория', practice: 'Практика', deal: 'по сделке' } as Record<string, string>)[tk.kind] ?? '' : '';
    push(t.creatorId, {
      key: t.key, at: t.createdAt, kind: training ? 'training' : 'task_set',
      title: training ? 'Отправил на обучение (Задачник, «Теория»)'
        : `Поставил задачу — ${svc}${kindLabel ? `, ${kindLabel}` : ''}${t.via === 'direct' ? ' (прямо в Битриксе)' : ''}`,
      detail: [tk?.metric && `тема «${tk.metric}»`, bx?.title ?? tk?.title].filter(Boolean).join(' · ') || null,
      service: t.service, via: t.via,
      who: nameOf(t.assigneeId) ?? tk?.manager ?? bx?.responsible_name ?? null,
      links: taskLinks(t.bitrixTaskId, tk?.deal_id ?? bx?.deal_id ?? null),
      dealId: dealOf(t.bitrixTaskId, tk?.deal_id ?? bx?.deal_id ?? null), taskId: strId(t.bitrixTaskId),
    });
    if (t.bitrixTaskId) setTasks.add(`${t.creatorId}:${t.bitrixTaskId}`);
  }
  // Автозадачи робота от его имени (собрание 03.12 п. 1): видны, но не «поставил». Назначение исполнителя по ним — ниже.
  for (const t of act.autoTasks) {
    const bx = t.bitrixTaskId ? bxInfo.get(String(t.bitrixTaskId)) : undefined;
    push(t.creatorId, {
      key: `auto:${t.key}`, at: t.createdAt, kind: 'auto',
      title: `Автозадача робота Битрикса — ${SERVICE_LABEL[t.service]} (поставлена от его имени)`,
      detail: bx?.title ?? null, service: t.service, via: 'direct',
      who: nameOf(t.assigneeId) ?? bx?.responsible_name ?? null,
      links: taskLinks(t.bitrixTaskId, bx?.deal_id ?? null),
      dealId: dealOf(t.bitrixTaskId, bx?.deal_id ?? null), taskId: strId(t.bitrixTaskId),
    });
  }

  // Канбан повторки: приёмки, возвраты, прочее (постановки уже выше — из loadRopTasks).
  const seenAcceptTask = new Set<string>(); // `${actor}:${taskId}` — закрытие Битрикса по ней второй раз не показываем
  for (const e of repeatEv) {
    if ((REPEAT_CREATE_EVENTS as readonly string[]).includes(e.event_type)) continue;
    const accept = (REPEAT_ACCEPT_EVENTS as readonly string[]).includes(e.event_type);
    const ret = e.event_type === 'task_returned';
    if ((accept || ret) && e.task_id) seenAcceptTask.add(`${e.actor}:${e.task_id}`);
    const bx = e.task_id ? bxInfo.get(e.task_id) : undefined;
    const isComment = e.event_type === 'task_comment_posted';
    const label = KANBAN_LABEL[e.event_type] ?? e.event_type;
    const base = accept ? `Принял задачу — Повторка${e.event_type === 'task_accepted_deal_closed' ? ', сделка закрыта' : e.event_type === 'task_accepted_postponed' ? ', клиент отложен' : ', работаем дальше'}`
      : ret ? 'Вернул на доработку — Повторка'
        : `Канбан повторки: ${label}`;
    push(e.actor, {
      key: `rk:${e.actor}:${e.event_type}:${new Date(e.ts).getTime()}:${e.task_id ?? e.deal_id ?? e.client_key ?? ''}`,
      at: iso(e.ts)!, kind: accept ? 'task_accept' : ret ? 'task_return' : 'kanban',
      // Текст возврата / приёмки лежит в самом событии — та же форма, что у склеенного комментария.
      title: !isComment && e.comment && (accept || ret) ? `${base}: «${e.comment.slice(0, 300)}»` : base,
      detail: bx?.title ?? null, service: 'repeat', via: 'mono',
      who: nameOf(e.manager_id) ?? bx?.responsible_name ?? null,
      links: taskLinks(e.task_id, e.deal_id, e.task_id ? bx?.group_id ?? REPEAT_PROJECT_GROUP_ID : null),
      dealId: dealOf(e.task_id, e.deal_id), taskId: strId(e.task_id),
      comment: isComment ? { text: e.comment } : undefined, part: `повторка: ${label}`,
    });
  }

  // Канбан больших (журнал Монолитики).
  for (const e of bigEv) {
    const op = e.op ?? 'other';
    const tid = e.task_id && /^\d+$/.test(e.task_id) ? e.task_id : null;
    const accept = BIG_ACCEPT_OPS.has(op), ret = op === 'return';
    // «Не продано» / брак: кнопка «Не продано → завершить» или перенос карточки в колонку «Не продано» (column — с 01.12).
    const lost = op === 'complete' || (op === 'move' && !!e.to_col && LOST_COLUMNS.has(e.to_col));
    if ((accept || ret || lost) && tid) seenAcceptTask.add(`${e.who}:${tid}`);
    const bx = tid ? bxInfo.get(tid) : undefined;
    const label = BIG_OP_LABEL[op] ?? op;
    const isComment = BIG_COMMENT_OPS.has(op);
    const common = {
      at: iso(e.ts)!, detail: bx?.title ?? null, service: 'big' as const, via: 'mono' as const,
      links: taskLinks(tid, e.deal_id), dealId: dealOf(tid, e.deal_id), taskId: tid,
    };
    const withText = (t: string) => (e.text ? `${t}: «${e.text.slice(0, 300)}»` : t);
    // Раздача карточки: перенос из «Новых» / нераспределённой задачи, при котором ей назначен исполнитель. Пишется в журнал
    // с 01.12 (payload.from/unassigned/to); у более ранних переносов этого нет — постановкой не считаем, без догадок.
    const handout = !lost && op === 'move' && !!e.to_id && (e.from_col === 'new' || e.unassigned === true);
    if ((op === 'reassign' || handout) && tid) {
      // Назначение исполнителя = постановка (собрание 30.11, п. 1): раз на задачу за день и не поверх своей постановки.
      const k = `${e.who}:${tid}`;
      if (setTasks.has(k)) continue;
      setTasks.add(k);
      push(e.who, {
        ...common, key: `bd:${e.who}:${op}:${new Date(e.ts).getTime()}:${tid}`, kind: 'task_set',
        title: withText(op === 'move' ? 'Поставил задачу — Большие чеки, раздал карточку из «Новых»' : 'Поставил задачу — Большие чеки, назначил исполнителя'),
        who: nameOf(e.to_id) ?? bx?.responsible_name ?? null,
      });
      continue;
    }
    const toCol = e.to_col ? COLUMN_TITLE.get(e.to_col) ?? null : null;
    push(e.who, {
      ...common, key: `bd:${e.who}:${op}:${new Date(e.ts).getTime()}:${tid ?? ''}`,
      kind: lost ? 'task_lost' : accept ? 'task_accept' : ret ? 'task_return' : 'kanban',
      title: isComment ? `Канбан больших: ${label}`
        : withText(lost ? (op === 'complete' ? 'Закрыл — не продано (Большие чеки)' : `Отправил в «${toCol ?? 'Не продано'}» — Большие чеки`)
          : accept ? BIG_ACCEPT_TITLE[op] ?? `Принял — Большие чеки (${label})`
            : ret ? 'Вернул на доработку — Большие чеки'
              : `Канбан больших: ${label}${op === 'move' && toCol ? ` → «${toCol}»` : ''}`),
      who: bx?.responsible_name ?? null,
      comment: isComment ? { text: e.text } : undefined, part: `большие: ${label}`,
    });
  }

  // Закрытия в Битриксе (в т.ч. через Задачник и вручную).
  const groupsSvc = (g: number | null): RopService | null => (g === REPEAT_PROJECT_GROUP_ID ? 'repeat' : null);
  for (const c of closures) {
    if (seenAcceptTask.has(`${c.closed_by}:${c.task_id}`)) continue;
    const checked = c.created_by === c.closed_by && c.responsible_id !== c.closed_by;
    push(c.closed_by, {
      key: `cl:${c.task_id}`, at: iso(c.closed_at)!, kind: checked ? 'task_accept' : 'task_done',
      title: checked ? 'Проверил и закрыл задачу' : 'Закрыл задачу',
      detail: c.title, service: groupsSvc(c.group_id), via: null,
      who: checked ? (nameOf(c.responsible_id) ?? c.responsible_name) : null,
      links: taskLinks(c.task_id, c.deal_id, c.group_id), dealId: dealOf(c.task_id, c.deal_id), taskId: c.task_id,
    });
  }

  // Прямо в Битриксе (события ONTASKUPDATE с автором): возвраты / возобновления и назначение исполнителя в больших.
  for (const t of bxMoves) {
    const svc = serviceOfGroup(groups, t.groupId);
    const common = {
      at: t.at, detail: t.title, service: svc, via: 'direct' as const,
      links: taskLinks(t.taskId, t.dealId, t.groupId), dealId: dealOf(t.taskId, t.dealId), taskId: t.taskId,
    };
    if (t.kind === 'reassign') {
      // Как «назначил исполнителя» в канбане (собрание 30.11 п. 1) — только проекты больших, раз на задачу за день.
      const k = `${t.actor}:${t.taskId}`;
      if (svc !== 'big' || setTasks.has(k)) continue;
      setTasks.add(k);
      push(t.actor, {
        ...common, key: `bxr:${t.actor}:${t.taskId}`, kind: 'task_set',
        title: 'Поставил задачу — Большие чеки, назначил исполнителя (прямо в Битриксе)',
        who: nameOf(t.toId) ?? t.responsibleName,
      });
      continue;
    }
    // Задачник возвращает задачу своей кнопкой тем же переходом в Битриксе (токен РОПа) — отличить нельзя, поэтому у его
    // проекта без «прямо в Битриксе»; канбаны больших / повторки отсеяны как следы своих кнопок (loadBitrixTransitions).
    push(t.actor, {
      ...common, key: `bxs:${t.actor}:${t.taskId}:${Date.parse(t.at)}`, kind: 'task_return', via: svc === 'tasker' ? null : 'direct',
      title: `${t.kind === 'return' ? 'Вернул на доработку' : 'Возобновил закрытую задачу'}${svc ? ` — ${SERVICE_LABEL[svc]}` : ''}${svc === 'tasker' ? '' : ' (прямо в Битриксе)'}`,
      who: nameOf(t.responsibleId) ?? t.responsibleName,
    });
  }

  // Разборы: сессии Задачника и «Практики» один на один. До начала слота — «запланирован», в итог не входит.
  for (const s of sessions) {
    const started = new Date(s.slot_start).getTime() <= now;
    const mgrs = (s.managers ?? []).filter(Boolean);
    meetingMin.set(`ses:${s.id}`, s.duration_min);
    push(s.rop, {
      key: `ses:${s.id}`, at: iso(s.slot_start)!, kind: 'meeting',
      title: `${started ? 'Разбор' : 'Разбор запланирован'}${s.metric ? `: ${s.metric}` : ''} · ${s.duration_min} мин${s.held_at ? ' · отмечен «Провёл»' : ''}`,
      detail: mgrs.length ? `${mgrs.length} чел.` : null, service: 'tasker', via: 'mono', who: mgrs.join(', ') || null,
      links: [{ label: 'Задачник', href: '/tasker?view=week' }], dealId: null, taskId: null,
    });
  }
  for (const t of solo) {
    meetingMin.set(`solo:${t.id}`, t.duration_min);
    push(t.creator, {
      key: `solo:${t.id}`, at: iso(t.slot_start)!, kind: 'meeting',
      title: `${new Date(t.slot_start).getTime() <= now ? 'Практика один на один' : 'Практика запланирована'} · ${t.duration_min} мин`,
      detail: t.title, service: 'tasker', via: 'mono', who: t.manager, links: taskLinks(t.bitrix_task_id, t.deal_id),
      dealId: dealOf(t.bitrix_task_id, t.deal_id), taskId: t.bitrix_task_id,
    });
  }

  // Регулярные собрания Задачника, где он организатор (ТЗ Задачника 30.11 п.8): вхождение дня + опрос менеджеров после
  // него (светофор, сводка «2 из 3: была, до 15 мин, полезно», тексты). Нет опроса — просто встреча.
  const [meetingRows, polls] = await Promise.all([
    safe('tasker_meetings', failed, [] as MeetingRow[], () => sys.query<MeetingRow>(
      `${MEETING_SELECT} WHERE m.cancelled_at IS NULL AND m.organizer_bitrix_id = ANY($1::text[])`, [ids]).then(r => r.rows)),
    loadPollViews({ organizerIds: ids, from: date, to: date }).catch(() => null),
  ]);
  const pollOf = new Map<string, MeetingPollView>((polls ?? []).map(p => [`${p.meetingId}:${p.date}`, p]));
  for (const m of meetingRows) {
    if (!expandDates(seriesOf(m), date, date).length || (m.cancelled_dates ?? []).includes(date)) continue;
    const start = occurrenceStart(date, m.start_time);
    const started = Date.parse(start) <= now;
    const poll = pollOf.get(`${m.id}:${date}`) ?? null;
    const key = `mtg:${m.id}:${date}`;
    meetingMin.set(key, m.duration_min);
    // Собрание — не разбор (собрание 03.12 п. 3: «это собрание-минутка, на которое я приглашал, один из трёх ответили»).
    const answered = poll ? poll.respondents.filter(r => r.answers.some(a => !a.skipped)).length : 0;
    if (poll && started) pollCount.set(key, { answered, asked: poll.respondents.length || poll.candidates });
    push(m.organizer_bitrix_id, {
      key, at: start, kind: 'gathering',
      title: `${started ? 'Собрание' : 'Собрание запланировано'}: ${m.title} · ${m.duration_min} мин${poll ? ` · опрос: ответили ${answered} из ${poll.respondents.length || poll.candidates}` : ''}`,
      detail: poll ? `Опрос менеджеров — ${poll.summary}` : null, service: 'tasker', via: 'mono', who: null,
      links: [{ label: 'собрание', href: `/tasker/meetings?meeting=${m.id}` }], dealId: null, taskId: null, poll,
    });
  }

  // Звонки — одна строка.
  for (const c of calls) {
    push(c.mid, {
      key: `calls:${c.mid}`, at: iso(c.first)!, kind: 'calls',
      title: `Звонки: ${c.n}, дозвон ${c.reached}, ${Math.round(c.sec / 60)} мин`, detail: 'с первого звонка дня; по минутам — в ленте дня',
      service: null, via: null, who: null, links: [{ label: 'лента дня', href: personDayUrl(c.mid, date) }], dealId: null, taskId: null,
    });
  }

  const finalItems = new Map<string, RopDayItem[]>();
  const persons: RopDayPerson[] = ids.map(id => {
    const merged = mergeComments((items.get(id) ?? []).sort((a, b) => a.at.localeCompare(b.at)));
    const parts = new Map<string, number>();
    for (const it of merged) if (it.kind === 'kanban') parts.set(it.part ?? 'прочее', (parts.get(it.part ?? 'прочее') ?? 0) + 1);
    const list: RopDayItem[] = merged.map(({ comment: _c, part: _p, ...it }) => it);
    finalItems.set(id, list);
    const s = zero();
    s.kanbanParts = [...parts].map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n || a.label.localeCompare(b.label, 'ru'));
    for (const it of list) {
      if (it.kind === 'task_set') s.set++;
      else if (it.kind === 'training') { s.training++; s.set++; }
      else if (it.kind === 'task_done') s.done++;
      else if (it.kind === 'task_accept') s.accepted++;
      else if (it.kind === 'task_return') s.returned++;
      else if (it.kind === 'task_lost') s.lost++;
      else if (it.kind === 'auto') s.auto++;
      else if (it.kind === 'kanban') s.kanban++;
      else if (it.kind === 'meeting' && Date.parse(it.at) <= now) {
        s.meetings++;
        s.meetingMin += meetingMin.get(it.key) ?? 0;
      } else if (it.kind === 'gathering' && Date.parse(it.at) <= now) {
        s.gatherings++;
        s.gatheringMin += meetingMin.get(it.key) ?? 0;
        const pc = pollCount.get(it.key);
        if (pc) { s.pollAnswered += pc.answered; s.pollAsked += pc.asked; }
      }
    }
    const c = calls.find(x => x.mid === id);
    if (c) { s.calls = c.n; s.callsReached = c.reached; s.callMin = Math.round(c.sec / 60); }
    // Первое / последнее действие — без запланированного и без автозадач робота (09:01 у Осипова — не его действие).
    const acts = list.filter(it => it.kind !== 'auto' && ((it.kind !== 'meeting' && it.kind !== 'gathering') || Date.parse(it.at) <= now));
    const team = teams.get(id) ?? [];
    return {
      id, name: nameOf(id) ?? `#${id}`, role: roleOf.get(id) ?? 'РОП',
      deptNames: [...new Set([byId.get(id)?.deptName, ...team.map(p => p.deptName)].filter((v): v is string => !!v))],
      teamSize: team.length, summary: s,
      firstAt: acts[0]?.at ?? null, lastAt: acts.length ? acts.reduce((m, x) => (x.at > m ? x.at : m), acts[0].at) : null,
    };
  }).sort((a, b) => a.name.localeCompare(b.name, 'ru'));

  const detailPerson = detailId ? persons.find(p => p.id === detailId) ?? null : null;
  const pollStats = detailPerson ? await organizerPollStats(detailPerson.id, now).catch(() => null) : null;
  const detailItems = detailPerson ? finalItems.get(detailPerson.id) ?? [] : [];
  const dealIds = [...new Set(detailItems.map(i => i.dealId).filter((v): v is string => !!v && /^\d+$/.test(v)))];
  const deals = dealIds.length
    ? await safe('sa.deals (сделки дня)', failed, [] as RopDayDeal[], async () => {
      const r = await an.query<{ id: string; title: string | null; amount: string | null; stage: string | null }>(
        `SELECT d.deal_id::text AS id, d.deal_name AS title, d.amount::text AS amount, s.name AS stage
           FROM sa.deals d LEFT JOIN sa.stages s ON s.id = d.stage_id
          WHERE d.deal_id = ANY($1::bigint[])`, [dealIds]);
      const got = new Map(r.rows.map(x => [x.id, x]));
      return dealIds.map(id => {
        const x = got.get(id);
        return { id, title: x?.title ?? null, amount: x?.amount != null ? Number(x.amount) : null, stage: x?.stage ?? null, url: dealUrl(id) };
      });
    })
    : [];
  return {
    date, generatedAt: new Date(now).toISOString(),
    rops: persons,
    detail: detailPerson ? { person: detailPerson, items: detailItems, deals, pollStats: pollStats && pollStats.month.total ? pollStats : null } : null,
    failed,
    notes: [
      'Время — МСК. «Поставил» — те же задачи, что в рейтинге РОПов: Задачник, канбан повторки (засчитывается нажавшему) и задачи, созданные прямо в Битриксе в проектах трёх сервисов, плюс «назначил исполнителя» в канбане больших чеков и раздача карточки из «Новых» / нераспределённых с назначением исполнителя (один раз на задачу за день). Раздача переносом карточки считается с 01.12: у более ранних переносов в журнале нет, откуда перенесли. Задачи вне этих проектов здесь не показываются.',
      'Комментарий и действие по той же задаче в пределах 2 минут — одна строка, текст комментария в кавычках. Текст пишется в журнал с 30.11; у более ранних событий — «с комментарием» без текста.',
      '«Прочие действия в канбанах» — всё, что не вошло в «поставил / проверил / вернул» и не склеилось с ними: переносы карточек, сроки, участники, отдельные комментарии, очередь и отказы повторки.',
      'Правки сделок без задач (смена стадии, даты) не показываются: в копии сделок нет автора правки — только ответственный.',
      '«Проверил» — закрыл задачу, которую ставил сам (исполнитель другой), или принял её в канбане повторки / больших. «Закрыл» — прочие закрытия, где он закрывающий (в т.ч. свои «Практики» — с 279 их исполнитель РОП).',
      'Разбор — сессия Задачника или «Практика» один на один по слоту в календаре; «отмечен «Провёл»» — РОП нажал кнопку. Собрание — регулярное собрание Задачника, где он организатор; светофор — опрос 2–3 участников-менеджеров после встречи (🟢 от 75 %, 🟡 40–75 % или ответы расходятся, 🔴 ниже 40 % или «не было», ⚫ никто не ответил).',
      'Автозадачи — задачи «прямо в Битриксе», поставленные от его имени пачкой: три и больше в одном сервисе с разрывом не больше 20 секунд (так их ставит робот больших чеков утром). В «поставил», рейтинг и «Отчёт → задача» не входят; действие РОПа по ним — назначение исполнителя (в канбане или прямо в Битриксе).',
      'Возвраты и назначения прямо в Битриксе — из событий Битрикса (автор перехода статуса / смены исполнителя): «вернул» — из «ждёт контроля» обратно в работу, «возобновил» — закрытую задачу снова открыл. Переход в пределах 10 минут от кнопки Монолитики по той же задаче — след этой кнопки, второй раз не считается. Действия, ушедшие от служебной учётки (вебхук), не видны.',
      'Исход приёмки в канбане больших: «принял ответ — работаем дальше» (задача не закрыта), «принял и закрыл», «не продано» — кнопка «Не продано → завершить» или перенос в колонку «Не продано» (перенос считается с 01.12). Закрытия прямо в Битриксе по исходу не делятся — «закрыл» / «проверил».',
      'Собрание — регулярное собрание Задачника, где он организатор, с опросом участников после встречи; разбор — сессия Задачника или «Практика» один на один. Считаются отдельно.',
      'Звонки — без пропущенных входящих и служебных строк обработчика.',
    ],
  };
}

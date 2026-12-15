// Автопереоткрытие «Практики»/«Теории», закрытых прямо в Битриксе без отчёта (решение владельца 11.12: «Yes, reopen»).
//
// Где узнаём о закрытии: живой снимок задач проекта (live.ts → persistStatuses) пишет bitrix_status = 5 и closed_at.
// Закрытие из Монолитики всегда ставит done_at (и отчёт done_note) ДО операции в Битриксе; приёмка/обучение — тоже
// done_at. Значит «закрыта в Битриксе, done_at пуст» = закрыли мимо Монолитики.
//
// Что делаем (фоновая задача «tasker», job.ts, раз в 5 минут): освежаем снимок, берём кандидатов, решение — planReopen
// (noReportReopenCore.ts). Переоткрываемой задаче сразу ставим в БД bitrix_status = 2 / closed_at = NULL (доска видит её
// открытой без ожидания Битрикса) и кладём в outbox: renew вебхуком (у владельца вебхука права админа портала) и
// комментарий в задачу. Outbox сам ретраит; строки outbox не удаляются — по ним и считается защита от петли:
// не чаще раза в 30 минут и не больше 3 раз на задачу, дальше — предупреждение в логе, задача остаётся закрытой
// с красной меткой «закрыта без отчёта» (как сейчас).
// Замеренные (есть verdict) — НЕ переоткрываем: после итога замера «Завершить» запрещено, задача застряла бы открытой
// (задача 278, 14.12: автозамер ставит итог с 00:00 контрольной даты, закрыли в 09:28 — она уже была замерена).
// Им один раз пишем в задачу «допишите отчёт кнопкой «Написать отчёт»» (outbox comment, reason 'no_report_measured').
// Выключатель без деплоя: tasker_settings key 'no_report_reopen' = {"off": true}.
// С 15.12 — и задача «Укажите адрес объекта» (БЧ газобетон, маркер TSK-bga…): закрыта в Битриксе без адреса → в работу,
// комментарий «укажите адрес в Монолитике». К сроку она не замеряется (checkDealsDue её пропускает) — verdict пуст.
import { systemDb } from '@/lib/db/clients';
import { appBaseUrl, loadSettings } from './config';
import { drainTask, enqueue } from './bitrix';
import { loadLiveTasks } from './live';
import { measuredNoReportComment, planReopen, reopenComment, REOPEN_SINCE_ISO, type ReopenHistory } from './noReportReopenCore';
import { isAddressTaskMarker } from '@/features/big-deals-kanban/gasbeton/rules';

/**
 * Кандидаты: закрыта в Битриксе (5), не по сделке, не отменена, без отчёта/закрытия из Монолитики, без итога замера
 * (у замеренной задачи жизнь окончена — переоткрывать нечего), и по ней не висит неотправленная смена статуса.
 */
export const NO_REPORT_REOPEN_SQL = `
  SELECT t.id, t.closed_at, t.marker FROM tasker_tasks t
   WHERE (COALESCE(t.kind, 'practice') IN ('practice', 'theory') OR t.marker LIKE 'TSK-bga%')
     AND t.cancelled_at IS NULL AND t.bitrix_task_id IS NOT NULL
     AND t.bitrix_status = 5 AND t.closed_at >= $1::timestamptz
     AND t.done_at IS NULL AND t.done_note IS NULL AND t.verdict IS NULL
     AND NOT EXISTS (SELECT 1 FROM tasker_bx_outbox o
                      WHERE o.task_id = t.id AND o.op IN ('status', 'review') AND o.status IN ('pending', 'running', 'error'))`;

/** Замеренные задачи, закрытые без отчёта, которым ещё не писали напоминание. */
export const NO_REPORT_MEASURED_SQL = `
  SELECT t.id FROM tasker_tasks t
   WHERE COALESCE(t.kind, 'practice') IN ('practice', 'theory')
     AND t.cancelled_at IS NULL AND t.bitrix_task_id IS NOT NULL
     AND t.bitrix_status = 5 AND t.closed_at >= $1::timestamptz
     AND t.done_at IS NULL AND t.done_note IS NULL AND t.verdict IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM tasker_bx_outbox o
                      WHERE o.task_id = t.id AND o.op = 'comment' AND o.payload->>'reason' = 'no_report_measured')`;

export async function reopenNoReportTasks(): Promise<{ reopened: number; skipped: number; reminded: number }> {
  const off = await systemDb().query<{ value: { off?: boolean } | null }>(`SELECT value FROM tasker_settings WHERE key = 'no_report_reopen'`)
    .catch(() => ({ rows: [] as { value: { off?: boolean } | null }[] }));
  if (off.rows[0]?.value?.off) return { reopened: 0, skipped: 0, reminded: 0 };
  const settings = await loadSettings();
  if (!settings.groupId) return { reopened: 0, skipped: 0, reminded: 0 };
  // Свежие статусы из Битрикса в tasker_tasks (кэш снимка ≤ 3 мин).
  await loadLiveTasks(settings.groupId);

  let reminded = 0;
  const measured = (await systemDb().query<{ id: string }>(NO_REPORT_MEASURED_SQL, [REOPEN_SINCE_ISO])).rows;
  for (const m of measured) {
    const id = Number(m.id);
    await enqueue(id, [{ op: 'comment', text: measuredNoReportComment(`${appBaseUrl()}/tasker?task=${id}`), reason: 'no_report_measured' }]);
    console.info(`[tasker] задача ${id} замерена и закрыта в Битриксе без отчёта — просим дописать отчёт (не переоткрываем)`);
    await drainTask(id, { force: true }).catch(e => console.warn('[tasker] напоминание об отчёте:', e instanceof Error ? e.message : e));
    reminded++;
  }

  const cands = (await systemDb().query<{ id: string; closed_at: Date; marker: string }>(NO_REPORT_REOPEN_SQL, [REOPEN_SINCE_ISO])).rows;
  const addressIds = new Set(cands.filter(c => isAddressTaskMarker(c.marker)).map(c => Number(c.id)));
  if (!cands.length) return { reopened: 0, skipped: 0, reminded };
  const ids = cands.map(c => Number(c.id));
  const hist = await systemDb().query<{ task_id: string; n: string; last_at: Date }>(
    `SELECT task_id, count(*) AS n, max(created_at) AS last_at FROM tasker_bx_outbox
      WHERE task_id = ANY($1::bigint[]) AND op = 'status' AND payload->>'reason' = 'no_report' GROUP BY task_id`, [ids]);
  const history = new Map<number, ReopenHistory>(hist.rows.map(h => [Number(h.task_id), { count: Number(h.n), lastAt: new Date(h.last_at).toISOString() }]));

  let reopened = 0, skipped = 0;
  for (const d of planReopen(cands.map(c => ({ id: Number(c.id), closedAt: new Date(c.closed_at).toISOString() })), history)) {
    if (d.action === 'skip') {
      skipped++;
      if (d.reason === 'limit') console.warn(`[tasker] задача ${d.id} снова закрыта в Битриксе без отчёта — лимит автопереоткрытий исчерпан, оставляем закрытой`);
      else if (d.reason === 'too_soon') console.info(`[tasker] задача ${d.id} закрыта без отчёта — переоткроем позже (не чаще раза в 30 мин)`);
      continue;
    }
    // Условие кандидата — ещё раз в UPDATE: между выборкой и записью задачу могли закрыть из Монолитики.
    const upd = await systemDb().query(
      `UPDATE tasker_tasks SET bitrix_status = 2, closed_at = NULL, updated_at = now()
        WHERE id = $1 AND bitrix_status = 5 AND done_at IS NULL AND done_note IS NULL AND verdict IS NULL AND cancelled_at IS NULL`, [d.id]);
    if (!upd.rowCount) continue;
    await enqueue(d.id, [
      { op: 'status', target: 'new', asBitrixId: null, reason: 'no_report' },
      { op: 'comment', text: reopenComment(`${appBaseUrl()}/tasker?task=${d.id}`, d.last, addressIds.has(d.id) ? 'address' : 'report') },
    ]);
    console.info(`[tasker] задача ${d.id} закрыта в Битриксе без отчёта — возвращаем в работу (${d.attempt}-й раз)`);
    await drainTask(d.id, { force: true }).catch(e => console.warn('[tasker] переоткрытие без отчёта:', e instanceof Error ? e.message : e));
    reopened++;
  }
  return { reopened, skipped, reminded };
}

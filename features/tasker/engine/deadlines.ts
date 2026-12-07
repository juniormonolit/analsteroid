// Переносы срока и контроль постановщика (собрание 03.12, ai_docs/fresh_docs/tz/2026-12-03_tasker.md п.1, п.3).
// Журнал переносов — tasker_deadline_changes (миграция 316): из Монолитики — с автором сразу; перенос прямо в Битриксе
// замечает синк живых задач (live.ts, source='bitrix', автор неизвестен) — автора и точное время подтягивает история
// задачи Битрикса (tasks.task.history.list, FIELD=DEADLINE) при открытии карточки. Таблицу читает и «Большой брат»
// (событие «перенёс срок +N дн.») — стык описан в WORKLOG 04.12.
// Код переживает обратный порядок выкатки (код раньше миграции 316): запись в новые колонки/таблицу — с откатом на 42703/42P01.
import { systemDb } from '@/lib/db/clients';
import { read, taskWebhook, writeOnce } from '@/features/repeat-kanban/engine/createDeal';
import type { TaskerDeadlineChange } from '../types';
import { bxHistoryDate, workDaysBetween } from './deadlineMath';

export { bxHistoryDate, workDaysBetween };

const undefinedSchema = (e: unknown) => ['42703', '42P01'].includes(String((e as { code?: string })?.code));

/** Записать перенос срока (из Монолитики). Без миграции 316 — молча пропускаем (перенос сам по себе сохранён). */
export async function logDeadlineChange(input: {
  taskId: number; oldDeadline: Date | string | null; newDeadline: string;
  byBitrixId: string | null; byName: string | null; source: 'monolitika' | 'review';
}): Promise<void> {
  const old = input.oldDeadline ? new Date(input.oldDeadline).toISOString() : null;
  if (old && Math.abs(Date.parse(old) - Date.parse(input.newDeadline)) < 60_000) return;
  await systemDb().query(
    `INSERT INTO tasker_deadline_changes (task_id, old_deadline, new_deadline, changed_by_bitrix_id, changed_by_name, source)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [input.taskId, old, input.newDeadline, input.byBitrixId, input.byName, input.source],
  ).catch(e => { if (!undefinedSchema(e)) throw e; });
}

/** Новые поля задачи после INSERT (контроль, исходный срок) — отдельным UPDATE, чтобы постановка работала и до миграции 316. */
export async function markCreated(taskId: number, opts: { control: boolean; deadline: string }): Promise<void> {
  await systemDb().query(`UPDATE tasker_tasks SET task_control = $2, deadline_initial = $3 WHERE id = $1`, [taskId, opts.control, opts.deadline])
    .catch(e => { if (!undefinedSchema(e)) throw e; });
}

/** Синк живых задач: срок в Битриксе отличается от нашего — перенесли в Битриксе. Пишем новый срок и строку журнала.
 *  Не трогаем задачи, изменённые из Монолитики после начала снимка, и задачи с неотправленной правкой срока в очереди —
 *  иначе устаревший снимок «откатил» бы свежий перенос из карточки. */
export async function persistDeadlines(list: { id: number; deadline: string | null }[], snapStartedAt: number): Promise<number> {
  const withDl = list.filter(t => t.deadline);
  if (!withDl.length) return 0;
  const r = await systemDb().query(
    `WITH x AS (SELECT * FROM unnest($1::bigint[], $2::text[]) AS x(bx, dl)),
     ch AS (
       SELECT t.id, t.deadline AS old_dl, x.dl::timestamptz AS new_dl
         FROM tasker_tasks t JOIN x ON t.bitrix_task_id = x.bx
        WHERE t.cancelled_at IS NULL
          AND date_trunc('minute', t.deadline) <> date_trunc('minute', x.dl::timestamptz)
          AND t.updated_at < to_timestamp($3::double precision / 1000)
          AND NOT EXISTS (SELECT 1 FROM tasker_bx_outbox o WHERE o.task_id = t.id
                            AND o.status IN ('pending', 'running', 'error') AND o.op IN ('update', 'review', 'create_task'))
     ),
     upd AS (UPDATE tasker_tasks t SET deadline = ch.new_dl, updated_at = now() FROM ch WHERE t.id = ch.id RETURNING t.id)
     INSERT INTO tasker_deadline_changes (task_id, old_deadline, new_deadline, source)
     SELECT ch.id, ch.old_dl, ch.new_dl, 'bitrix' FROM ch JOIN upd ON upd.id = ch.id`,
    [withDl.map(t => t.id), withDl.map(t => t.deadline), snapStartedAt],
  ).catch(e => { if (undefinedSchema(e)) return { rowCount: 0 }; throw e; });
  return r.rowCount ?? 0;
}

interface BxHistoryItem {
  id?: number | string; createdDate?: string; field?: string;
  value?: { from?: string | number | null; to?: string | number | null };
  user?: { id?: number | string; name?: string; lastName?: string; login?: string };
}

/** Подтянуть переносы из истории задачи Битрикса (с автором) в журнал. Строки синка без автора с тем же новым
 *  сроком заменяются строкой истории. Ошибка Битрикса — не ошибка карточки: показываем то, что есть в журнале. */
export async function pullBitrixDeadlineHistory(taskId: number, bxTaskId: number): Promise<void> {
  const res = await read<{ list?: BxHistoryItem[] }>('tasks.task.history.list', {
    taskId: bxTaskId, filter: { FIELD: 'DEADLINE' }, order: { createdDate: 'asc' },
  }).catch(e => { console.warn('[tasker] история срока из Битрикса:', e instanceof Error ? e.message : e); return null; });
  const items = (res?.list ?? []).filter(h => (h.field ?? 'DEADLINE') === 'DEADLINE');
  for (const h of items) {
    const to = bxHistoryDate(h.value?.to);
    const hid = Number(h.id ?? 0);
    if (!to || !hid) continue;
    const from = bxHistoryDate(h.value?.from);
    const at = h.createdDate && !Number.isNaN(Date.parse(h.createdDate)) ? new Date(h.createdDate).toISOString() : new Date().toISOString();
    const name = [h.user?.name, h.user?.lastName].filter(Boolean).join(' ').trim() || h.user?.login || null;
    const uid = h.user?.id ? String(h.user.id) : null;
    // Перенос из Монолитики уже записан с автором — историю Битрикса для него не дублируем.
    const dupe = await systemDb().query(
      `SELECT 1 FROM tasker_deadline_changes WHERE task_id = $1 AND source <> 'bitrix'
          AND date_trunc('minute', new_deadline) = date_trunc('minute', $2::timestamptz)
          AND abs(extract(epoch FROM changed_at - $3::timestamptz)) < 600 LIMIT 1`, [taskId, to, at],
    ).catch(e => { if (undefinedSchema(e)) return null; throw e; });
    if (!dupe) return; // нет миграции 316
    if (dupe.rowCount) continue;
    await systemDb().query(
      `DELETE FROM tasker_deadline_changes WHERE task_id = $1 AND source = 'bitrix' AND bitrix_history_id IS NULL
          AND date_trunc('minute', new_deadline) = date_trunc('minute', $2::timestamptz)`, [taskId, to]);
    await systemDb().query(
      `INSERT INTO tasker_deadline_changes (task_id, old_deadline, new_deadline, changed_by_bitrix_id, changed_by_name, source, bitrix_history_id, changed_at)
       VALUES ($1, $2, $3, $4, $5, 'bitrix', $6, $7)
       ON CONFLICT (task_id, bitrix_history_id) WHERE bitrix_history_id IS NOT NULL DO NOTHING`,
      [taskId, from, to, uid, name, hid, at]);
  }
}

/** История переносов для карточки: журнал (+ свежая история Битрикса), старые — первыми. */
export async function deadlineHistory(taskId: number, bxTaskId: number | null): Promise<TaskerDeadlineChange[]> {
  if (bxTaskId) await pullBitrixDeadlineHistory(taskId, bxTaskId).catch(e =>
    console.warn('[tasker] история срока:', e instanceof Error ? e.message : e));
  const r = await systemDb().query<{
    id: string; old_deadline: Date | null; new_deadline: Date; changed_by_bitrix_id: string | null; changed_by_name: string | null; source: string; changed_at: Date;
  }>(`SELECT id, old_deadline, new_deadline, changed_by_bitrix_id, changed_by_name, source, changed_at
        FROM tasker_deadline_changes WHERE task_id = $1 ORDER BY changed_at, id`, [taskId])
    .catch(e => { if (undefinedSchema(e)) return { rows: [] }; throw e; });
  return r.rows.map(x => ({
    id: Number(x.id),
    from: x.old_deadline ? new Date(x.old_deadline).toISOString() : null,
    to: new Date(x.new_deadline).toISOString(),
    byBitrixId: x.changed_by_bitrix_id ? Number(x.changed_by_bitrix_id) : null,
    byName: x.changed_by_name,
    source: x.source === 'review' ? 'review' : x.source === 'bitrix' ? 'bitrix' : 'monolitika',
    at: new Date(x.changed_at).toISOString(),
    workDays: x.old_deadline ? workDaysBetween(new Date(x.old_deadline).toISOString(), new Date(x.new_deadline).toISOString()) : null,
  }));
}

// ── Разовый перевод старых задач по сделке на контроль (ТЗ п.1) ──────────────────────────────────────────────

export interface ControlBackfillResult {
  candidates: number; updated: number; skipped: number; failed: { taskId: number; bitrixTaskId: number; error: string }[];
  dryRun: boolean;
}

/** Открытые задачи по сделке без контроля (созданы до 02.12) и — с 07.12 («закрывает только РОП») — любые открытые, где
 *  исполнитель сам менеджер (бэкфилл 279), а постановщик другой → tasks.task.update TASK_CONTROL=Y + task_control=true.
 *  dryRun (по умолчанию) — только считает: в боевые задачи Битрикса без явного --apply не пишем. */
export async function backfillDealControl(opts: { apply: boolean; limit?: number }): Promise<ControlBackfillResult> {
  const r = await systemDb().query<{ id: string; bitrix_task_id: string }>(
    `SELECT t.id, t.bitrix_task_id FROM tasker_tasks t
      WHERE (t.kind = 'deal' OR (t.executor_bitrix_id = t.manager_bitrix_id AND t.creator_bitrix_id IS DISTINCT FROM t.executor_bitrix_id))
        AND NOT t.task_control AND t.cancelled_at IS NULL AND t.bitrix_task_id IS NOT NULL
        AND COALESCE(t.bitrix_status, 2) NOT IN (5, 7)
      ORDER BY t.id LIMIT $1`, [opts.limit ?? 1000]);
  const out: ControlBackfillResult = { candidates: r.rows.length, updated: 0, skipped: 0, failed: [], dryRun: !opts.apply };
  if (!opts.apply) return out;
  for (const row of r.rows) {
    const bx = Number(row.bitrix_task_id);
    try {
      const cur = await read<{ task?: { status?: string; taskControl?: string } }>('tasks.task.get', { taskId: bx, select: ['ID', 'STATUS', 'TASK_CONTROL'] });
      const st = Number(cur?.task?.status ?? 0);
      if (!st || st === 5 || st === 7) { out.skipped++; continue; }
      if (cur?.task?.taskControl !== 'Y') {
        await writeOnce(taskWebhook(), 'tasks.task.update', { taskId: bx, fields: { TASK_CONTROL: 'Y', ALLOW_CHANGE_DEADLINE: 'N' } });
      }
      await systemDb().query(`UPDATE tasker_tasks SET task_control = true, updated_at = now() WHERE id = $1`, [row.id]);
      out.updated++;
    } catch (e) {
      out.failed.push({ taskId: Number(row.id), bitrixTaskId: bx, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

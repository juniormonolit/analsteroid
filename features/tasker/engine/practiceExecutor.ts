// «Практика» на менеджере — разбор и разовая правка (собрание 07.12, ТЗ 2026-12-07_tasker.md п.1: Осипов открыл практику
// Черникова — «задача должна быть на Новикова… он ответственный за результаты»). Исполнитель практики — РОП менеджера.
// Кандидаты — открытые практики, где исполнитель в Монолитике или в Битриксе = сам менеджер. По каждой читаем задачу
// Битрикса (RESPONSIBLE_ID, CREATED_BY) и относим к одному из случаев:
//   created_on_manager    — поставили так (в Монолитике и в Битриксе — менеджер);
//   moved_to_manager      — в Монолитике РОП, в Битриксе сменили на менеджера;
//   bitrix_already_rop    — в Монолитике менеджер, а в Битриксе уже РОП (случай Черникова/Новикова: сдавал Новиков,
//                           а «Ведёт» показывал менеджера) — правится только строка Монолитики;
//   other                 — в Битриксе кто-то третий (не трогаем, только в журнал).
// --apply: исполнитель → РОП (tasks.task.update RESPONSIBLE_ID + контроль постановщика, если он не сам РОП) и комментарий
// в задачу; в tasker_tasks — executor_* и bitrix_responsible_id. ПИШЕТ В БОЕВЫЕ ЗАДАЧИ — только по решению владельца.
import { systemDb } from '@/lib/db/clients';
import { read, taskWebhook, writeOnce } from '@/features/repeat-kanban/engine/createDeal';

export type PracticeCase = 'created_on_manager' | 'moved_to_manager' | 'bitrix_already_rop' | 'other' | 'closed_in_bitrix';

export interface PracticeAuditRow {
  taskId: number; bitrixTaskId: number; createdAt: string;
  manager: string; rop: string | null; creator: string | null;
  executorInMonolitika: string | null; responsibleInBitrix: string | null; createdByInBitrix: string | null;
  status: number | null; case: PracticeCase; action?: 'bitrix_and_db' | 'db_only' | 'skipped'; error?: string;
}

export interface PracticeAuditResult {
  dryRun: boolean; candidates: number; byCase: Record<string, number>; fixed: number; failed: number; rows: PracticeAuditRow[];
}

interface Cand {
  id: string; bitrix_task_id: string; created_at: Date; manager_bitrix_id: string; manager_name: string | null;
  rop_bitrix_id: string | null; rop_name: string | null; creator_bitrix_id: string | null; creator_name: string | null;
  executor_bitrix_id: string | null; executor_name: string | null; resp: string | null;
}

const label = (id: string | null, name: string | null) => (id ? `${name ?? '#' + id} (${id})` : null);

export async function auditPracticeOnManager(opts: { apply: boolean; limit?: number }): Promise<PracticeAuditResult> {
  const r = await systemDb().query<Cand>(
    `SELECT t.id, t.bitrix_task_id, t.created_at, t.manager_bitrix_id, t.manager_name, t.rop_bitrix_id, t.rop_name,
            t.creator_bitrix_id, t.creator_name, t.executor_bitrix_id, t.executor_name,
            to_jsonb(t) ->> 'bitrix_responsible_id' AS resp
       FROM tasker_tasks t
      WHERE COALESCE(t.kind, 'practice') = 'practice' AND t.cancelled_at IS NULL AND t.bitrix_task_id IS NOT NULL
        AND t.verdict IS NULL AND COALESCE(t.bitrix_status, 2) NOT IN (5, 7)
        AND (t.executor_bitrix_id = t.manager_bitrix_id OR to_jsonb(t) ->> 'bitrix_responsible_id' = t.manager_bitrix_id)
      ORDER BY t.id LIMIT $1`, [opts.limit ?? 500]);
  const out: PracticeAuditResult = { dryRun: !opts.apply, candidates: r.rows.length, byCase: {}, fixed: 0, failed: 0, rows: [] };
  for (const c of r.rows) {
    const bx = Number(c.bitrix_task_id);
    const row: PracticeAuditRow = {
      taskId: Number(c.id), bitrixTaskId: bx, createdAt: c.created_at.toISOString(),
      manager: label(c.manager_bitrix_id, c.manager_name)!, rop: label(c.rop_bitrix_id, c.rop_name), creator: label(c.creator_bitrix_id, c.creator_name),
      executorInMonolitika: label(c.executor_bitrix_id, c.executor_name), responsibleInBitrix: null, createdByInBitrix: null,
      status: null, case: 'other',
    };
    try {
      const cur = await read<{ task?: { status?: string; responsibleId?: string; createdBy?: string } }>('tasks.task.get',
        { taskId: bx, select: ['ID', 'STATUS', 'RESPONSIBLE_ID', 'CREATED_BY'] });
      const resp = cur?.task?.responsibleId ? String(cur.task.responsibleId) : null;
      row.responsibleInBitrix = resp;
      row.createdByInBitrix = cur?.task?.createdBy ? String(cur.task.createdBy) : null;
      row.status = Number(cur?.task?.status ?? 0) || null;
      const m = c.manager_bitrix_id;
      row.case = row.status === 5 || row.status === 7 ? 'closed_in_bitrix'
        : resp === m && c.executor_bitrix_id === m ? 'created_on_manager'
        : resp === m ? 'moved_to_manager'
        : resp && resp === c.rop_bitrix_id ? 'bitrix_already_rop'
        : 'other';
      if (opts.apply) {
        if (row.case === 'created_on_manager' || row.case === 'moved_to_manager') {
          if (!c.rop_bitrix_id || c.rop_bitrix_id === m) { row.action = 'skipped'; }
          else {
            const rop = c.rop_bitrix_id;
            const control = !!c.creator_bitrix_id && c.creator_bitrix_id !== rop;
            await writeOnce(taskWebhook(), 'tasks.task.update', { taskId: bx, fields: { RESPONSIBLE_ID: Number(rop), ...(control ? { TASK_CONTROL: 'Y' } : {}) } });
            await writeOnce(taskWebhook(), 'task.commentitem.add', { TASKID: bx, FIELDS: { POST_MESSAGE:
              `[B]Исполнитель — РОП ${c.rop_name ?? ''}[/B] (Задачник Монолитики, собрание 07.12): практика — разбор РОПа с менеджером, отвечает и сдаёт РОП.` } })
              .catch(() => {});
            await fixDb(c.id, rop, c.rop_name, control);
            row.action = 'bitrix_and_db';
            out.fixed++;
          }
        } else if (row.case === 'bitrix_already_rop') {
          await fixDb(c.id, c.rop_bitrix_id!, c.rop_name, false);
          row.action = 'db_only';
          out.fixed++;
        } else row.action = 'skipped';
      }
    } catch (e) {
      row.error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
      out.failed++;
    }
    out.byCase[row.case] = (out.byCase[row.case] ?? 0) + 1;
    out.rows.push(row);
  }
  return out;
}

async function fixDb(id: string, rop: string, ropName: string | null, control: boolean): Promise<void> {
  await systemDb().query(
    `UPDATE tasker_tasks SET executor_bitrix_id = $2, executor_name = COALESCE($3, '#' || $2)${control ? ', task_control = true' : ''}, updated_at = now() WHERE id = $1`,
    [id, rop, ropName]);
  await systemDb().query('UPDATE tasker_tasks SET bitrix_responsible_id = $2 WHERE id = $1', [id, rop])
    .catch(e => { if ((e as { code?: string })?.code !== '42703') throw e; });
}

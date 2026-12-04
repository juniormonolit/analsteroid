// Запасной источник журнала — чужой поток sa.bitrix_task_payload_raw (prev/task/changed, ~5 тыс. событий в день,
// лаг до 5 мин, бывали дыры: 31.10–11.11). Дозаливка за всё, что там есть, и подхват новых строк — одной функцией
// по курсору id (logist_task_event_cursor 'payload_raw'). Дубли с нашим вебхуком отсекает recordSnapshot (±15 мин,
// тот же «стал»), повтор той же строки — уникальный индекс (source, source_ref).
// Из payload достаём только статусы, людей, даты и CHAT_ID — название/описание задачи из БД даже не выбираются.
import { analyticsDb } from '@/lib/db/clients';
import { notifyLogistTaskChanged } from './hooks';
import { payloadTransition } from './snapshot';
import { getCursor, logistGroupIds, recordSnapshot, setCursor, touchTaskChat } from './repo';

export const PAYLOAD_CURSOR = 'payload_raw';
const PAGE = 5000;

const side = (s: 'prev' | 'task') => `jsonb_strip_nulls(jsonb_build_object(
  'REAL_STATUS', p.payload#>>'{${s},REAL_STATUS}', 'STATUS', p.payload#>>'{${s},STATUS}', 'status', p.payload#>>'{${s},status}',
  'subStatus', p.payload#>>'{${s},subStatus}',
  'RESPONSIBLE_ID', coalesce(p.payload#>>'{${s},RESPONSIBLE_ID}', p.payload#>>'{${s},responsibleId}'),
  'GROUP_ID', coalesce(p.payload#>>'{${s},GROUP_ID}', p.payload#>>'{${s},groupId}'),
  'CREATED_BY', coalesce(p.payload#>>'{${s},CREATED_BY}', p.payload#>>'{${s},createdBy}'),
  'CREATED_DATE', coalesce(p.payload#>>'{${s},CREATED_DATE}', p.payload#>>'{${s},createdDate}'),
  'CHANGED_BY', coalesce(p.payload#>>'{${s},CHANGED_BY}', p.payload#>>'{${s},changedBy}'),
  'CHANGED_DATE', coalesce(p.payload#>>'{${s},CHANGED_DATE}', p.payload#>>'{${s},changedDate}'),
  'STATUS_CHANGED_BY', coalesce(p.payload#>>'{${s},STATUS_CHANGED_BY}', p.payload#>>'{${s},statusChangedBy}'),
  'STATUS_CHANGED_DATE', coalesce(p.payload#>>'{${s},STATUS_CHANGED_DATE}', p.payload#>>'{${s},statusChangedDate}'),
  'CLOSED_DATE', coalesce(p.payload#>>'{${s},CLOSED_DATE}', p.payload#>>'{${s},closedDate}'),
  'CHAT_ID', coalesce(p.payload#>>'{${s},CHAT_ID}', p.payload#>>'{${s},chatId}')))`;

interface Raw {
  id: string; task_id: string; event: string; received_at: Date;
  prev: Record<string, unknown> | null; task: Record<string, unknown> | null;
  status_changed: boolean; resp_changed: boolean; cur_group: number | null;
}

export interface BackfillResult { scanned: number; ours: number; written: number; lastId: number; done: boolean }

/**
 * Обработать новые строки payload_raw после курсора. maxPages — сколько страниц по 5000 за вызов
 * (первая дозаливка истории — несколько вызовов подряд; дальше хватает одной страницы на тик).
 */
export async function syncFromPayloadRaw(o: { maxPages?: number } = {}): Promise<BackfillResult> {
  const groups = await logistGroupIds();
  let lastId = await getCursor(PAYLOAD_CURSOR);
  const res: BackfillResult = { scanned: 0, ours: 0, written: 0, lastId, done: false };
  if (!groups.size) return { ...res, done: true };
  for (let page = 0; page < (o.maxPages ?? 1); page++) {
    const r = await analyticsDb().query<Raw>(
      `SELECT p.id::text, p.task_id::text, p.event, p.received_at,
              ${side('prev')} AS prev, ${side('task')} AS task,
              coalesce((p.payload->'changed') ?| array['STATUS', 'REAL_STATUS', 'status'], false) AS status_changed,
              coalesce((p.payload->'changed') ?| array['RESPONSIBLE_ID', 'responsibleId'], false) AS resp_changed,
              c.group_id AS cur_group
         FROM sa.bitrix_task_payload_raw p
         LEFT JOIN sa.bitrix_task_current c ON c.task_id = p.task_id
        WHERE p.id > $1 AND upper(p.event) IN ('ONTASKADD', 'ONTASKUPDATE')
        ORDER BY p.id LIMIT $2`, [lastId, PAGE],
    );
    res.scanned += r.rows.length;
    for (const x of r.rows) {
      const groupHint = Number(x.task?.GROUP_ID ?? x.task?.groupId ?? x.cur_group ?? 0) || null;
      if (!groupHint || !groups.has(groupHint)) continue;
      const tr = payloadTransition({
        id: Number(x.id), taskId: Number(x.task_id), event: x.event, receivedAt: new Date(x.received_at).toISOString(),
        prev: x.prev, task: x.task,
      }, groupHint);
      if (!tr) continue;
      res.ours++;
      let known = tr.known;
      // prev без статуса/исполнителя, а в changed их нет — значит, не менялись: «было» = «стало»
      if (known && known.status === null && !x.status_changed) known = { ...known, status: tr.snap.status };
      if (known && known.responsibleId === null && !x.resp_changed) known = { ...known, responsibleId: tr.snap.responsibleId };
      if (known && ((known.status === null && x.status_changed) || (known.responsibleId === null && x.resp_changed))) known = undefined;
      const row = await recordSnapshot(tr.snap, 'payload_raw', {
        event: x.event.toUpperCase(), sourceRef: Number(x.id), fallbackAt: new Date(x.received_at).toISOString(),
        known: known === undefined ? 'asOf' : known,
      });
      if (row) {
        res.written++;
        if (tr.snap.chatId) await touchTaskChat(tr.snap.taskId, tr.snap.groupId, tr.snap.chatId, false);
        await notifyLogistTaskChanged({ taskId: tr.snap.taskId, groupId: tr.snap.groupId, kind: 'transition', source: 'payload_raw' });
      }
    }
    if (r.rows.length) {
      lastId = Number(r.rows[r.rows.length - 1]!.id);
      await setCursor(PAYLOAD_CURSOR, lastId);
    }
    if (r.rows.length < PAGE) { res.done = true; break; }
  }
  res.lastId = lastId;
  return res;
}

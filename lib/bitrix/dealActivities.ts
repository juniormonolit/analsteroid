// Открытые дела сделок из Битрикса — для своего досинка снимка (lib/jobs/dealActivitiesSync.ts,
// решение владельца 03.12 «Свой досинк дел»). Только чтение Битрикса, БД здесь не трогаем —
// модуль можно гонять сухим прогоном локально.
//
// Формат элемента — как у sa.deals.activities от n8n (задача #5594):
//   {activity_id, type, name, responsible_id, date_create, date_end}
//   type = PROVIDER_ID (CRM_TASKS_TASK тоже кладём — отчёты фильтруют его сами);
//   date_end = DEADLINE как есть, включая заглушку «без срока» '9999-12-31T00:00:00+03:00'
//   (у задач END_TIME пустой, а DEADLINE — заглушка; проверено 03.12 на сделке 284811).

import { bx } from '@/lib/bitrix/notify';

export interface SnapshotItem {
  activity_id: string;
  type: string;
  name: string | null;
  responsible_id: string | null;
  date_create: string | null;
  date_end: string | null;
}

interface BxActivity {
  ID: string; OWNER_ID?: string; PROVIDER_ID?: string; SUBJECT?: string | null;
  RESPONSIBLE_ID?: string | null; CREATED?: string | null; DEADLINE?: string | null;
}

/** Битрикс: 50 записей на команду, 50 команд в batch. */
const PAGE = 50;
const BATCH_CMDS = 50;
/** Цепочка «>ID из последней строки предыдущей команды» в одном batch. */
const CHAIN_CMDS = 10;
const OWNER_TYPE_DEAL = '2';
const SNAPSHOT_SELECT = ['ID', 'OWNER_ID', 'PROVIDER_ID', 'SUBJECT', 'RESPONSIBLE_ID', 'CREATED', 'DEADLINE'];

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const str = (v: string | null | undefined): string | null => (v === undefined || v === null || v === '' ? null : String(v));

/** Время в формате, который понимает фильтр Битрикса: ISO с офсетом МСК. */
export function mskIso(ms: number): string {
  return new Date(ms + 3 * 3600_000).toISOString().slice(0, 19) + '+03:00';
}

export function toSnapshotItem(a: BxActivity): SnapshotItem {
  return {
    activity_id: String(a.ID),
    type: String(a.PROVIDER_ID ?? ''),
    name: str(a.SUBJECT),
    responsible_id: str(a.RESPONSIBLE_ID),
    date_create: str(a.CREATED),
    date_end: str(a.DEADLINE),
  };
}

/** Стабильный порядок — чтобы «изменилось ли» сравнивалось по смыслу, а не по порядку ответа. */
export function sortSnapshot(items: SnapshotItem[]): SnapshotItem[] {
  return [...items].sort((a, b) => Number(a.activity_id) - Number(b.activity_id));
}

export interface ChangedResult { dealIds: number[]; activities: number; requests: number }

/**
 * Сделки, у которых дела менялись после `sinceIso` (`>LAST_UPDATED`, OWNER_TYPE_ID=2). Берём только
 * ID/OWNER_ID; пагинация цепочкой >ID внутри batch (2500 дел за HTTP-запрос). Цепочка честна, пока
 * команды полные: после первой неполной Битрикс подставляет пустой >ID и следующие команды начинают
 * сначала — их отбрасываем. Замер 03.12 днём: ~250 изменённых дел по ~100 сделкам за 15 минут → 1 запрос.
 */
export async function listChangedActivityDeals(webhook: string, sinceIso: string, maxRequests = 20): Promise<ChangedResult> {
  const deals = new Set<number>();
  let activities = 0, requests = 0, lastId = 0;
  for (; requests < maxRequests;) {
    const cmd: Record<string, string> = {};
    for (let i = 0; i < CHAIN_CMDS; i++) {
      const idExpr = i === 0 ? String(lastId) : `$result[c${i - 1}][${PAGE - 1}][ID]`;
      const qs = new URLSearchParams({
        'order[ID]': 'ASC', 'filter[OWNER_TYPE_ID]': OWNER_TYPE_DEAL, 'filter[>LAST_UPDATED]': sinceIso,
        'filter[>ID]': idExpr, start: '-1', 'select[0]': 'ID', 'select[1]': 'OWNER_ID',
      });
      cmd[`c${i}`] = `crm.activity.list?${qs}`;
    }
    const body = await bx(webhook, 'batch', { halt: 0, cmd });
    requests++;
    const res = (body?.result?.result ?? {}) as Record<string, BxActivity[]>;
    const errs = body?.result?.result_error;
    if (errs && Object.keys(errs).length) throw new Error(`crm.activity.list (изменённые): ${JSON.stringify(errs).slice(0, 300)}`);
    let full = true;
    for (let i = 0; i < CHAIN_CMDS && full; i++) {
      const part = res[`c${i}`] ?? [];
      for (const a of part) {
        activities++;
        lastId = Math.max(lastId, Number(a.ID));
        const owner = Number(a.OWNER_ID);
        if (owner > 0) deals.add(owner);
      }
      full = part.length === PAGE;
    }
    if (!full) break;
  }
  return { dealIds: [...deals], activities, requests };
}

export interface OpenActivitiesResult {
  /** Сделка → её открытые дела. Сделки без открытых дел — с пустым массивом (это тоже ответ). */
  byDeal: Map<number, SnapshotItem[]>;
  /** Сделки, по которым Битрикс вернул ошибку, — их не пишем (останется прежний снимок). */
  failed: number[];
  requests: number;
}

/**
 * ВСЕ открытые дела (COMPLETED=N) указанных сделок: команда на сделку, 50 команд в batch,
 * между batch-запросами пауза `pauseMs`. Сделка с >50 открытыми делами (result_next) дочитывается
 * обычными запросами по страницам.
 */
export async function fetchOpenActivities(webhook: string, dealIds: number[], pauseMs: number,
  onChunk?: (chunk: Map<number, SnapshotItem[]>) => Promise<void>): Promise<OpenActivitiesResult> {
  const byDeal = new Map<number, SnapshotItem[]>();
  const failed: number[] = [];
  let requests = 0;
  for (let i = 0; i < dealIds.length; i += BATCH_CMDS) {
    if (requests > 0 && pauseMs > 0) await sleep(pauseMs);
    const chunk = dealIds.slice(i, i + BATCH_CMDS);
    const cmd: Record<string, string> = {};
    for (const id of chunk) {
      const qs = new URLSearchParams({
        'filter[OWNER_TYPE_ID]': OWNER_TYPE_DEAL, 'filter[OWNER_ID]': String(id), 'filter[COMPLETED]': 'N',
        'order[ID]': 'ASC',
      });
      SNAPSHOT_SELECT.forEach((f, n) => qs.append(`select[${n}]`, f));
      cmd[`d${id}`] = `crm.activity.list?${qs}`;
    }
    const body = await bx(webhook, 'batch', { halt: 0, cmd });
    requests++;
    const res = (body?.result?.result ?? {}) as Record<string, BxActivity[]>;
    const next = (body?.result?.result_next ?? {}) as Record<string, number>;
    const errs = (body?.result?.result_error ?? {}) as Record<string, unknown>;
    const out = new Map<number, SnapshotItem[]>();
    for (const id of chunk) {
      const key = `d${id}`;
      if (errs[key] || !(key in res)) { failed.push(id); continue; }
      const items = (res[key] ?? []).map(toSnapshotItem);
      let start = next[key];
      let ok = true;
      while (start) {
        await sleep(pauseMs);
        try {
          const page = await bx(webhook, 'crm.activity.list', {
            filter: { OWNER_TYPE_ID: OWNER_TYPE_DEAL, OWNER_ID: id, COMPLETED: 'N' },
            order: { ID: 'ASC' }, select: SNAPSHOT_SELECT, start,
          });
          requests++;
          items.push(...((page?.result ?? []) as BxActivity[]).map(toSnapshotItem));
          start = page?.next;
        } catch { ok = false; break; }
      }
      if (!ok) { failed.push(id); continue; }
      out.set(id, sortSnapshot(items));
    }
    for (const [k, v] of out) byDeal.set(k, v);
    if (onChunk && out.size) await onChunk(out);
  }
  return { byDeal, failed, requests };
}

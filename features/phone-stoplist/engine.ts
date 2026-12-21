// Стоп-лист номеров: проверка карточки (по событию Битрикса или опросом) → сообщение бота «Монолитика».
// Ничего в Битриксе не меняет и не удаляет (решение владельца 21.12) — только сообщает.
//
// Два пути, один и тот же checkEntity:
//   • событие: app/api/bitrix/crm-events (исходящий вебхук ONCRMCONTACTADD/UPDATE, ONCRMCOMPANYADD/UPDATE);
//   • страховка: phoneStoplistPollTick раз в 15 минут (instrumentation.ts, ключ phoneStoplist в BACKGROUND_JOBS_ALLOW) —
//     карточки, изменённые после отметки crm_phone_stoplist_state.polled_until.
// Повторов нет: crm_phone_stoplist_hits (PK карточка+номер) — по одной карточке и номеру сообщаем один раз.
// В лог — только ID карточки и маска номера.
import { systemDb } from '@/lib/db/clients';
import { bx, getBotFunctionConfig, sendBitrixBotMessage } from '@/lib/bitrix/notify';
import { restSlot } from '@/lib/bitrix/restLimiter';
import { resolveEmployeeName } from '@/lib/org/employeeDirectory';
import { portalBaseUrl } from '@/features/tasker/engine/config';
import {
  maskPhone, matchStoplist, phonesOf, recipientsOf, stoplistBotMessage,
  type CrmEntityType, type EntitySnapshot, type StopEntry,
} from './rules';

export const PHONE_STOPLIST_CHANNEL = 'phone_stoplist' as const;
const POLL_PAGE_LIMIT = 20;            // страниц по 50 на тип за тик — 1000 карточек; хвост доберёт следующий тик
const FIRST_POLL_LOOKBACK_MS = 15 * 60_000;
const POLL_OVERLAP_MS = 2 * 60_000;    // часы Битрикса и наши расходятся — небольшой нахлёст, повторы режет hits

const webhook = () => process.env.BITRIX_WEBHOOK_URL || '';

let listCache: { at: number; list: StopEntry[] } | null = null;
async function loadStoplist(): Promise<StopEntry[]> {
  if (listCache && Date.now() - listCache.at < 60_000) return listCache.list;
  const r = await systemDb().query<{ phone_hash: string; last4: string; main_contact_id: string | null; main_company_id: string | null }>(
    `SELECT phone_hash, last4, main_contact_id, main_company_id FROM crm_phone_stoplist WHERE enabled`);
  const list = r.rows.map(x => ({
    hash: x.phone_hash, last4: x.last4,
    mainContactId: x.main_contact_id === null ? null : Number(x.main_contact_id),
    mainCompanyId: x.main_company_id === null ? null : Number(x.main_company_id),
  }));
  listCache = { at: Date.now(), list };
  return list;
}

interface BxCrmRow { ID: string; PHONE?: unknown; DATE_CREATE?: string; CREATED_BY_ID?: string; MODIFY_BY_ID?: string; DATE_MODIFY?: string }
const num = (v: unknown) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

function snapshotOf(entity: CrmEntityType, row: BxCrmRow): EntitySnapshot {
  return {
    entity, id: Number(row.ID), phones: phonesOf(row.PHONE),
    createdAt: row.DATE_CREATE ? new Date(row.DATE_CREATE) : null,
    createdBy: num(row.CREATED_BY_ID), modifiedBy: num(row.MODIFY_BY_ID),
  };
}

/** Проверить карточку; при совпадении — записать и сообщить. Возвращает число отправленных уведомлений (карточек-нарушений). */
export async function checkEntity(
  snap: EntitySnapshot, opts: { add: boolean; via: 'event' | 'poll'; createdSince?: Date },
): Promise<number> {
  const list = await loadStoplist();
  const hits = matchStoplist(snap, list, { add: opts.add, now: new Date(), createdSince: opts.createdSince });
  let sent = 0;
  for (const hit of hits) {
    const ins = await systemDb().query(
      `INSERT INTO crm_phone_stoplist_hits (entity_type, entity_id, phone_hash, kind, actor_id, via)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING 1`,
      [snap.entity, snap.id, hit.entry.hash, hit.kind, hit.actorId, opts.via]);
    if (!ins.rowCount) continue;   // уже сообщали (или карточка в базовой отметке «была до стоп-листа»)
    const actorName = hit.actorId ? await resolveEmployeeName(hit.actorId).catch(() => null) : null;
    const text = stoplistBotMessage({ hit, entity: snap.entity, id: snap.id, actorName, portal: portalBaseUrl() });
    const cfg = await getBotFunctionConfig(PHONE_STOPLIST_CHANNEL);
    let ok = 0;
    for (const to of recipientsOf(cfg)) {
      ok += await sendBitrixBotMessage(to, text, undefined, PHONE_STOPLIST_CHANNEL).then(id => (id ? 1 : 0)).catch(() => 0);
    }
    await systemDb().query(
      `UPDATE crm_phone_stoplist_hits SET notify_state = $5, notified_at = now()
        WHERE entity_type = $1 AND entity_id = $2 AND phone_hash = $3 AND kind = $4`,
      [snap.entity, snap.id, hit.entry.hash, hit.kind, ok ? 'sent' : 'failed']);
    console.log(`[phoneStoplist] ${snap.entity} ${snap.id}: ${hit.kind === 'created' ? 'создана' : 'вписан номер'} ${maskPhone(hit.entry.last4)} (${opts.via}), сообщений: ${ok}`);
    sent++;
  }
  return sent;
}

/** По событию Битрикса: дочитать карточку и проверить. Стоп-лист пуст — Битрикс не трогаем. */
export async function checkFromEvent(entity: CrmEntityType, id: number, add: boolean): Promise<void> {
  if ((await loadStoplist()).length === 0) return;
  await restSlot();
  const body = await bx(webhook(), entity === 'contact' ? 'crm.contact.get' : 'crm.company.get', { id });
  const row = body?.result as BxCrmRow | undefined;
  if (!row?.ID) return;
  await checkEntity(snapshotOf(entity, row), { add, via: 'event' });
}

/** Битрикс принимает в фильтре дату с часовым поясом. */
const bxDateTime = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, '+00:00');

export interface PollResult { checked: number; notified: number; until: string }

/** Опрос-страховка: карточки, изменённые после отметки. Один исполнитель на кластер (advisory lock). */
export async function phoneStoplistPollTick(): Promise<PollResult | null> {
  const lockClient = await systemDb().connect();
  try {
    const lock = await lockClient.query<{ ok: boolean }>(`SELECT pg_try_advisory_lock(hashtext('phone_stoplist_poll')) AS ok`);
    if (!lock.rows[0]?.ok) return null;
    try {
      if ((await loadStoplist()).length === 0) return { checked: 0, notified: 0, until: '' };
      const st = await systemDb().query<{ polled_until: Date | null }>(`SELECT polled_until FROM crm_phone_stoplist_state WHERE id = 1`);
      const startedAt = new Date();
      const prev = st.rows[0]?.polled_until ?? null;
      const from = prev ? new Date(prev.getTime() - POLL_OVERLAP_MS) : new Date(startedAt.getTime() - FIRST_POLL_LOOKBACK_MS);
      let checked = 0, notified = 0;
      let until = startedAt;
      for (const entity of ['contact', 'company'] as const) {
        let start: number | undefined = 0;
        let pages = 0;
        let lastSeen: Date | null = null;
        while (start !== undefined && pages < POLL_PAGE_LIMIT) {
          await restSlot();
          const body = await bx(webhook(), entity === 'contact' ? 'crm.contact.list' : 'crm.company.list', {
            filter: { '>=DATE_MODIFY': bxDateTime(from) },
            order: { DATE_MODIFY: 'ASC', ID: 'ASC' },
            select: ['ID', 'PHONE', 'DATE_CREATE', 'DATE_MODIFY', 'CREATED_BY_ID', 'MODIFY_BY_ID'],
            start,
          });
          const rows = (body?.result ?? []) as BxCrmRow[];
          for (const row of rows) {
            checked++;
            if (row.DATE_MODIFY) lastSeen = new Date(row.DATE_MODIFY);
            notified += await checkEntity(snapshotOf(entity, row), { add: false, via: 'poll', createdSince: from });
          }
          start = typeof body?.next === 'number' ? body.next : undefined;
          pages++;
        }
        // Не дочитали всё (лимит страниц) — отметку двигаем только до последней прочитанной карточки.
        if (start !== undefined && lastSeen && lastSeen < until) until = lastSeen;
      }
      await systemDb().query(
        `INSERT INTO crm_phone_stoplist_state (id, polled_until) VALUES (1, $1)
         ON CONFLICT (id) DO UPDATE SET polled_until = EXCLUDED.polled_until`, [until]);
      return { checked, notified, until: until.toISOString() };
    } finally {
      await lockClient.query(`SELECT pg_advisory_unlock(hashtext('phone_stoplist_poll'))`).catch(() => null);
    }
  } finally {
    lockClient.release();
  }
}

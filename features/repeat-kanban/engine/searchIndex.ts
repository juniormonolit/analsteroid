// Поиск на доске повторки (владелец 17.12: «что угодно, чтобы туда можно было хуйнуть») — данные для строки поиска.
// Объём: у РОПа ~12 тыс. заказчиков, поэтому тяжёлое собирается ОДИН раз на всю компанию в снимок (кэш 10 мин, протухший
// отдаётся сразу и обновляется в фоне — как shippedGroups.ts), а не на каждый запрос доски:
//   * сделки заказчика (только заказчики повторки; воронки 0–3, последние 20): название, товары и группы; номера — всех;
//   * адреса объектов сделок (deal_addresses — UF_ADDRESS_COORDS, без самовывоза);
//   * тексты задач, которые ставили из канбана (комментарий РОПа) — журнал repeat_kanban_events;
//   * отчёт менеджера по задаче (repeat_task_notes) — по № задачи;
//   * РОП и отдел менеджера — sa.org_resolved_hierarchy;
//   * телефоны (только цифры) и ИНН — client_search_keys (миграция 333), докачиваются из Битрикса фоном (warmSearchKeys).
// Остальное (имя, теги, менеджер, № и название задачи) — уже есть на доске, board.ts дописывает при сравнении.
// ПДн: телефоны хранятся только нормализованными цифрами, нигде не выводятся и не пишутся в лог.
import { analyticsDb, systemDb } from '@/lib/db/clients';
import { bx } from '@/lib/bitrix/notify';
import { CLIENT_KEY_SQL } from '@/features/customers/engine/clientKey';
import { phoneKey } from '@/features/big-deals-kanban/engine/search';
import { hayOf } from './searchMatch';

export interface SearchIndex {
  /** Ключ заказчика → строка поиска (сделки, товары, тексты задач, адреса, ИНН). */
  text: Map<string, string>;
  /** Ключ заказчика → № всех его сделок. */
  dealIds: Map<string, number[]>;
  /** Ключ заказчика → телефоны (phoneKey). */
  phones: Map<string, string[]>;
  /** № задачи → отчёт менеджера (searchNorm не нужен — board склеит через hayOf). */
  notes: Map<number, string>;
  /** Менеджер (Битрикс-id) → «РОП | отдел». */
  org: Map<string, string>;
  at: number;
}

const TTL = 10 * 60_000;
/** Предел строки поиска заказчика в снимке (как SEARCH_MAX у БЧ): ~60 тыс. заказчиков × ≤ 2000 символов. */
export const SNAPSHOT_MAX = 2000;
const STALE_OK = 6 * 3600_000;
const g = globalThis as unknown as { __repeatSearch?: { hit: SearchIndex | null; inflight: Promise<SearchIndex> | null } };
const state = (g.__repeatSearch ??= { hit: null, inflight: null });

/** Снимок для поиска. Первый поиск после старта ждёт сборку; дальше — мгновенно (обновление в фоне). */
export async function fetchSearchIndex(): Promise<SearchIndex> {
  const hit = state.hit;
  if (hit && Date.now() - hit.at < TTL) return hit;
  if (!state.inflight) {
    state.inflight = loadSearchIndex().then(ix => { state.hit = ix; return ix; }).finally(() => { state.inflight = null; });
  }
  if (hit && Date.now() - hit.at < STALE_OK) { state.inflight.catch(() => {}); return hit; }
  return state.inflight;
}

/** «c»/«x» — контакт, «k» — компания: ключ телефонов/ИНН (x-ключ — тот же контакт). */
const refOf = (k: string) => (k.startsWith('x') ? `c${k.slice(1)}` : k);

async function loadSearchIndex(): Promise<SearchIndex> {
  const t0 = Date.now();
  const empty = <T,>() => ({ rows: [] as T[] });
  // Каждый источник — своим запросом с catch: нет вспомогательной таблицы — поиск живёт без этого поля, снимок не падает
  // (прод 17.12: sa.request_addresses нет — первая версия с адресами в запросе сделок уронила бы весь снимок).
  const [deals, tasks, notes, org, keys, addrs] = await Promise.all([
    // Только заказчики повторки (была повторная сделка или отгрузка; прод 17.12: без отбора — 247 тыс., max 61 тыс.
    // символов). Товары — только по последним 20 сделкам (считаются уже после ранжирования), текст ≤ 2000.
    // Номера сделок — все (до 300): номер ищется точно, это дёшево.
    analyticsDb().query<{ client_key: string; ids: string[]; contacts: string[] | null; text: string | null }>(
      `WITH r AS (
         SELECT client_key, deal_id, contact_id, rep, row_number() OVER (PARTITION BY client_key ORDER BY deal_id DESC) AS rn FROM (
           SELECT (${CLIENT_KEY_SQL}) AS client_key, d.deal_id, coalesce(d.contact_id, 0) AS contact_id,
                  (d.delivered_at IS NOT NULL OR d.funnel_id IN (2, 3)) AS rep
             FROM sa.deals d WHERE d.funnel_id IN (0, 1, 2, 3)
         ) a WHERE client_key IS NOT NULL
       ), keep AS (
         SELECT client_key, (array_agg(deal_id::text ORDER BY deal_id DESC))[1:300] AS ids FROM r GROUP BY client_key HAVING bool_or(rep)
       )
       SELECT k.client_key, k.ids,
              left(string_agg(concat_ws(' ', d.deal_name, d.head_group_name, pr.t), ' | ' ORDER BY r.deal_id DESC), ${SNAPSHOT_MAX}) AS text,
              array_remove(array_agg(DISTINCT CASE WHEN k.client_key LIKE 'k%' AND r.contact_id > 0 THEN r.contact_id::text END), NULL) AS contacts
         FROM keep k
         JOIN r ON r.client_key = k.client_key AND r.rn <= 20
         JOIN sa.deals d ON d.deal_id = r.deal_id
         LEFT JOIN LATERAL (SELECT string_agg(DISTINCT concat_ws(' ', p->>'name', p->>'head_group_name'), ' ') AS t
                              FROM jsonb_array_elements(coalesce(d.products, '[]'::jsonb)) p) pr ON true
        GROUP BY k.client_key, k.ids`,
    ).catch(e => { console.warn('[repeat-search] сделки:', e instanceof Error ? e.message : e); return empty<{ client_key: string; ids: string[]; contacts: string[] | null; text: string | null }>(); }),
    systemDb().query<{ client_key: string; text: string | null }>(
      `SELECT client_key, string_agg(c, ' | ') AS text FROM (
         SELECT client_key, left(payload->>'comment', 600) AS c, row_number() OVER (PARTITION BY client_key ORDER BY id DESC) AS rn
           FROM repeat_kanban_events
          WHERE client_key IS NOT NULL AND coalesce(payload->>'comment', '') <> ''
            AND event_type IN ('task_created', 'deal_task_created', 'deal_returned_from_reject', 'task_returned', 'hidden', 'task_rescheduled')
       ) x WHERE rn <= 6 GROUP BY client_key`,
    ).catch(e => { console.warn('[repeat-search] журнал:', e instanceof Error ? e.message : e); return empty<{ client_key: string; text: string | null }>(); }),
    systemDb().query<{ task_id: string; text: string | null }>(
      `SELECT task_id::text, left(note->>'text', 600) AS text FROM repeat_task_notes WHERE coalesce(note->>'text', '') <> ''`,
    ).catch(() => empty<{ task_id: string; text: string | null }>()),
    analyticsDb().query<{ id: string; rop: string | null; dept: string | null }>(
      `SELECT DISTINCT ON (manager_bitrix_user_id) manager_bitrix_user_id::text AS id, rop_name AS rop, department_name AS dept
         FROM sa.org_resolved_hierarchy WHERE is_active AND manager_bitrix_user_id IS NOT NULL ORDER BY manager_bitrix_user_id`,
    ).catch(() => empty<{ id: string; rop: string | null; dept: string | null }>()),
    systemDb().query<{ client_ref: string; phones: string[] | null; inn: string[] | null }>(
      'SELECT client_ref, phones, inn FROM client_search_keys',
    ).catch(() => empty<{ client_ref: string; phones: string[] | null; inn: string[] | null }>()), // до миграции 333 — без телефонов
    // Адреса объектов из сделок (UF_ADDRESS_COORDS, кэш lib/bitrix/dealAddress.ts, миграции 216–219); самовывоз — не адрес.
    systemDb().query<{ client_key: string; text: string | null }>(
      `SELECT client_key, left(string_agg(DISTINCT address, ' | '), 600) AS text FROM deal_addresses
        WHERE found AND NOT coalesce(is_pickup, false) AND client_key IS NOT NULL AND coalesce(btrim(address), '') <> ''
        GROUP BY client_key`,
    ).catch(e => { console.warn('[repeat-search] адреса:', e instanceof Error ? e.message : e); return empty<{ client_key: string; text: string | null }>(); }),
  ]);
  const addr = new Map(addrs.rows.map(r => [r.client_key, r.text ?? '']));
  // «Контактное имя» у компании (владелец 17.12): имена контактов её сделок — из кэша имён (lib/bitrix/clientNames.ts).
  const contactKeys = [...new Set(deals.rows.flatMap(r => (r.contacts ?? []).slice(0, 10).map(id => `c${id}`)))];
  const names = contactKeys.length ? await systemDb().query<{ client_key: string; name: string | null }>(
    'SELECT client_key, name FROM client_names WHERE client_key = ANY($1) AND name IS NOT NULL', [contactKeys],
  ).then(r => new Map(r.rows.map(x => [x.client_key, x.name ?? ''])), () => new Map<string, string>()) : new Map<string, string>();
  const keyRows = new Map(keys.rows.map(r => [r.client_ref, r]));
  const taskText = new Map(tasks.rows.map(r => [r.client_key, r.text ?? '']));
  const text = new Map<string, string>();
  const dealIds = new Map<string, number[]>();
  const phones = new Map<string, string[]>();
  const all = new Set([...deals.rows.map(r => r.client_key), ...taskText.keys()]); // адрес без сделок повторки — не заказчик доски
  const dealRow = new Map(deals.rows.map(r => [r.client_key, r]));
  for (const k of all) {
    const d = dealRow.get(k);
    const kr = keyRows.get(refOf(k));
    if (d) dealIds.set(k, d.ids.map(Number).filter(n => n > 0));
    if (kr?.phones?.length) phones.set(k, kr.phones);
    const people = (d?.contacts ?? []).slice(0, 10).map(id => names.get(`c${id}`));
    // Старые сделки — в конце: обрезка по SNAPSHOT_MAX съедает их хвост, а не имена/ИНН/свежие задачи.
    text.set(k, hayOf([...people, ...(kr?.inn ?? []), addr.get(k), taskText.get(k), d?.text]).slice(0, SNAPSHOT_MAX));
  }
  // Две копии снимка живут только пока собирается новый (старый отдаётся поиску); присвоение state.hit отпускает старый.
  const ix: SearchIndex = {
    text, dealIds, phones,
    notes: new Map(notes.rows.map(r => [Number(r.task_id), r.text ?? ''])),
    org: new Map(org.rows.map(r => [r.id, [r.rop, r.dept].filter(Boolean).join(' | ')])),
    at: Date.now(),
  };
  console.info(`[repeat-search] снимок поиска: заказчиков ${text.size}, с телефонами ${phones.size}, ${Date.now() - t0} мс`);
  return ix;
}

// ── Телефоны и ИНН из Битрикса (их нет в базах аналитики) ─────────────────────────────────────────
// Как прогрев имён (lib/bitrix/clientNames.ts): фоном, один на процесс, не чаще раза в 30 мин, пачками по 50, только
// отсутствующие или старше 30 дней. Только чтение Битрикса: crm.contact.list / crm.company.list (PHONE) и
// crm.requisite.list (RQ_INN). В базу — только цифры.
const KEYS_TTL_DAYS = 30;
const WARM_EVERY_MS = 30 * 60_000;
const gw = globalThis as unknown as { __repeatSearchWarm?: { running: boolean; at: number } };
const warm = (gw.__repeatSearchWarm ??= { running: false, at: 0 });
const PAGE = 50;

type BxEnt = { ID: string; PHONE?: { VALUE?: string }[] };
type BxReq = { ENTITY_TYPE_ID: string; ENTITY_ID: string; RQ_INN?: string };

/** Телефоны и ИНН пачки ссылок «c…»/«k…» из Битрикса (только чтение). */
export async function fetchKeysFromBitrix(refs: string[]): Promise<Map<string, { phones: string[]; inn: string[] }>> {
  const out = new Map<string, { phones: string[]; inn: string[] }>();
  const webhook = process.env.BITRIX_WEBHOOK_URL || '';
  if (!webhook) return out;
  const put = (ref: string) => { let v = out.get(ref); if (!v) out.set(ref, v = { phones: [], inn: [] }); return v; };
  for (const [prefix, method, typeId] of [['c', 'crm.contact.list', 3], ['k', 'crm.company.list', 4]] as const) {
    const ids = refs.filter(r => r.startsWith(prefix)).map(r => r.slice(1));
    for (let i = 0; i < ids.length; i += PAGE) {
      const part = ids.slice(i, i + PAGE);
      const ents = ((await bx(webhook, method, { filter: { '@ID': part }, select: ['ID', 'PHONE'] }))?.result ?? []) as BxEnt[];
      for (const e of ents) {
        const v = put(`${prefix}${e.ID}`);
        v.phones = [...new Set((e.PHONE ?? []).map(p => phoneKey(p.VALUE)).filter((x): x is string => !!x))].slice(0, 10);
      }
      const reqs = ((await bx(webhook, 'crm.requisite.list', { filter: { ENTITY_TYPE_ID: typeId, '@ENTITY_ID': part }, select: ['ENTITY_TYPE_ID', 'ENTITY_ID', 'RQ_INN'] }))?.result ?? []) as BxReq[];
      for (const r of reqs) {
        const inn = String(r.RQ_INN ?? '').replace(/\D/g, '');
        if (inn.length === 10 || inn.length === 12) { const v = put(`${prefix}${r.ENTITY_ID}`); if (!v.inn.includes(inn)) v.inn.push(inn); }
      }
      for (const id of part) put(`${prefix}${id}`); // не нашлось — тоже штампуем, чтобы не спрашивать снова 30 дней
    }
  }
  return out;
}

export function warmSearchKeys(clientKeys: string[]): void {
  if (warm.running || Date.now() - warm.at < WARM_EVERY_MS || clientKeys.length === 0) return;
  warm.running = true;
  warm.at = Date.now();
  void (async () => {
    const t0 = Date.now();
    const refs = [...new Set(clientKeys.map(refOf))];
    const have = await systemDb().query<{ client_ref: string }>(
      `SELECT client_ref FROM client_search_keys WHERE client_ref = ANY($1) AND synced_at > now() - make_interval(days => $2)`, [refs, KEYS_TTL_DAYS],
    );
    const fresh = new Set(have.rows.map(r => r.client_ref));
    const missing = refs.filter(r => !fresh.has(r));
    for (let i = 0; i < missing.length; i += 500) {
      const got = await fetchKeysFromBitrix(missing.slice(i, i + 500));
      for (const [ref, v] of got) {
        await systemDb().query(
          `INSERT INTO client_search_keys (client_ref, phones, inn, synced_at) VALUES ($1, $2, $3, now())
           ON CONFLICT (client_ref) DO UPDATE SET phones = EXCLUDED.phones, inn = EXCLUDED.inn, synced_at = now()`,
          [ref, v.phones, v.inn],
        );
      }
    }
    if (missing.length) console.log(`[repeat-search] телефоны/ИНН: ${missing.length} заказчиков, ${Math.round((Date.now() - t0) / 1000)} с`);
  })().catch(e => console.warn('[repeat-search] прогрев телефонов/ИНН не удался:', e instanceof Error ? e.message : e))
    .finally(() => { warm.running = false; });
}

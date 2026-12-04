// Задачи КЛИЕНТА для окна задачи повторки (владелец 04.12: «Задачи связанные с клиентом должны выводиться в виде
// табов чатов как в больших чеках»). У больших вкладки — задачи той же сделки; у повторки клиент возвращается
// редко и через новую сделку, поэтому берём все сущности клиента:
//   - контакт и компания клиента (UF_CRM_TASK = C_<id> / CO_<id>);
//   - сделки клиента из sa.deals (D_<id>): компании — её сделки и сделки контакта без компании; без компании —
//     сделки контакта. Свежие первыми, не больше CLIENT_DEALS_LIMIT; сделка самой задачи — всегда.
// Окно: ОТКРЫТЫЕ задачи — любой давности (висящая задача снабжения годичной давности — тоже про клиента), закрытые —
// изменённые за CLIENT_CLOSED_DAYS (180 дн. ≈ цикл повторной покупки; 60 дн. больших тут отрезали бы прошлый заказ).
// Одна команда tasks.task.list на сущность (фильтр UF_CRM_TASK массивом Битрикс выполняет ~48 с, одиночный ~1 с),
// свежие 50 по CHANGED_DATE, отбор открытые/за 180 дн. — у нас. Вкладок — не больше CLIENT_TASKS_MAX.
// Доступ к связанной (чтение, файл, сообщение) — clientOwns: задача привязана к сущности этого клиента, не шире.
import { analyticsDb } from '@/lib/db/clients';
import { bxBatch, taskWebhook, type BatchCmd } from '@/features/big-deals-kanban/engine/rest';
import { personOf, rememberName, taskState } from '@/features/big-deals-kanban/engine/enrich';
import { taskUrl } from '@/features/big-deals-kanban/engine/config';
import type { BigRelatedTask } from '@/features/big-deals-kanban/engine/types';

const CLIENT_DEALS_LIMIT = 10;
const CLIENT_CLOSED_DAYS = 180;
const CLIENT_TASKS_MAX = 30;

export interface ClientScope {
  contactId: number | null;
  companyId: number | null;
  /** Сделка задачи повторки (подпись «эта сделка»). */
  dealId: number;
  dealIds: number[];
}

const ufIds = (uf: string[] | null | undefined, prefix: 'C' | 'CO') =>
  (uf ?? []).map(String).map(x => new RegExp(`^${prefix}_(\\d+)$`).exec(x)?.[1]).filter((x): x is string => !!x).map(Number);

/** Клиент задачи: контакт/компания сделки задачи, а если сделки нет — C_/CO_ из привязки самой задачи. */
export async function clientScopeOf(dealId: number, deal: { contactId: number | null; companyId: number | null }, uf: string[] | null | undefined): Promise<ClientScope> {
  const contactId = deal.contactId ?? (dealId ? null : ufIds(uf, 'C')[0] ?? null);
  const companyId = deal.companyId ?? (dealId ? null : ufIds(uf, 'CO')[0] ?? null);
  const dealIds = await clientDeals(contactId, companyId).catch(() => [] as number[]);
  return { contactId, companyId, dealId, dealIds: [...new Set([dealId, ...dealIds].filter(n => n > 0))].slice(0, CLIENT_DEALS_LIMIT + 1) };
}

/** Где сделка клиента: компании — её сделки и сделки контакта без компании; без компании — сделки контакта. */
const OWN_SQL = `(($1::bigint IS NOT NULL AND company_id = $1) OR ($2::bigint IS NOT NULL AND contact_id = $2 AND ($1::bigint IS NULL OR coalesce(company_id, 0) = 0)))`;

async function clientDeals(contactId: number | null, companyId: number | null): Promise<number[]> {
  if (!contactId && !companyId) return [];
  const r = await analyticsDb().query<{ deal_id: string }>(
    `SELECT deal_id::text AS deal_id FROM sa.deals WHERE ${OWN_SQL} ORDER BY deal_id DESC LIMIT ${CLIENT_DEALS_LIMIT}`, [companyId, contactId],
  );
  return r.rows.map(x => Number(x.deal_id)).filter(n => n > 0);
}

const keysOf = (s: ClientScope) => [
  ...s.dealIds.map(id => `D_${id}`),
  ...(s.companyId ? [`CO_${s.companyId}`] : []),
  ...(s.contactId ? [`C_${s.contactId}`] : []),
];

/** К чему относится задача — подпись на вкладке: сделка важнее контакта/компании. */
function scopeLabel(uf: string[], s: ClientScope): string | null {
  const deals = uf.filter(k => /^D_\d+$/.test(k)).map(k => Number(k.slice(2))).filter(id => s.dealIds.includes(id));
  if (deals.includes(s.dealId)) return 'эта сделка';
  if (deals.length) return `сделка № ${deals[0]}`;
  if (s.companyId && uf.includes(`CO_${s.companyId}`)) return 'компания';
  if (s.contactId && uf.includes(`C_${s.contactId}`)) return 'контакт';
  return null;
}

interface BxRow {
  id: string; title: string; status: string; subStatus?: string; group?: { name?: string } | unknown[];
  responsibleId?: string; responsible?: { id: string; name: string }; changedDate?: string | null; ufCrmTask?: string[] | null;
}
const SELECT = ['ID', 'TITLE', 'STATUS', 'SUB_STATUS', 'GROUP_ID', 'RESPONSIBLE_ID', 'CHANGED_DATE', 'UF_CRM_TASK'];

/** Задачи клиента, кроме exclude: открытые любые + закрытые за 180 дн., свежие первыми. */
export async function clientTasks(s: ClientScope, exclude: number): Promise<BigRelatedTask[]> {
  const keys = keysOf(s);
  if (!keys.length) return [];
  const cmds: Record<string, BatchCmd> = {};
  keys.forEach((k, i) => { cmds[`k${i}`] = { method: 'tasks.task.list', params: { filter: { UF_CRM_TASK: k }, select: SELECT, order: { CHANGED_DATE: 'desc' } } }; });
  // По 4 команды в пачке (пачки параллельно по 3): Битрикс выполняет команды внутри batch последовательно.
  const r = await bxBatch<{ tasks: BxRow[] }>(taskWebhook(), cmds, 4);
  const since = new Date(Date.now() - CLIENT_CLOSED_DAYS * 86400_000).toISOString();
  const seen = new Map<number, BigRelatedTask>();
  for (const page of Object.values(r.result)) for (const t of page?.tasks ?? []) {
    const id = Number(t.id);
    if (!id || id === exclude || seen.has(id)) continue;
    const state = taskState(t.status, t.subStatus);
    const changedAt = t.changedDate ? new Date(t.changedDate).toISOString() : null;
    const closed = state === 'done' || Number(t.status) === 7;
    if (closed && (!changedAt || changedAt < since)) continue;
    if (t.responsible) rememberName(t.responsible.id, t.responsible.name);
    seen.set(id, {
      id, title: t.title,
      groupName: t.group && !Array.isArray(t.group) ? t.group.name ?? null : null,
      state, responsible: personOf(t.responsibleId), changedAt, url: taskUrl(id),
      scope: scopeLabel((t.ufCrmTask ?? []).map(String), s),
    });
  }
  return [...seen.values()].sort((x, y) => (y.changedAt ?? '').localeCompare(x.changedAt ?? '')).slice(0, CLIENT_TASKS_MAX);
}

/** Задача (её UF_CRM_TASK) привязана к сущности этого клиента: контакт, компания или сделка клиента — в том числе
 *  старше лимита вкладок (проверяется по sa.deals тем же правилом, что clientDeals). Не шире. */
export async function clientOwns(s: ClientScope, uf: string[] | null | undefined): Promise<boolean> {
  const list = (uf ?? []).map(String);
  if (keysOf(s).some(k => list.includes(k))) return true;
  const deals = list.filter(k => /^D_\d+$/.test(k)).map(k => Number(k.slice(2))).filter(n => n > 0).slice(0, 20);
  if (!deals.length || (!s.contactId && !s.companyId)) return false;
  const r = await analyticsDb().query<{ n: string }>(
    `SELECT count(*)::text AS n FROM sa.deals WHERE deal_id = ANY($3::bigint[]) AND ${OWN_SQL}`, [s.companyId, s.contactId, deals],
  ).catch(() => ({ rows: [{ n: '0' }] }));
  return Number(r.rows[0]?.n) > 0;
}

// Окно задачи канбана повторных (ТЗ 03.12 «удобство как в больших чеках», п. 1–3): чат задачи целиком, телефоны
// клиента, участники — свежим чтением Битрикса при открытии окна (на доску не влияет).
// Доступ (п. 2: «номер — ПДн, виден только тем, кому видна задача, права те же, что у шторки больших»):
// задача проекта «Повторные продажи» И (исполнитель — в зоне смотрящего (ropScope) ИЛИ смотрящий — участник задачи).
// Чтение — вебхуком (read), как у приёмки; записи здесь нет.
import type { SessionUser } from '@/lib/auth/session';
import { hasPerm } from '@/lib/auth/perms';
import { ropScope } from '@/features/tv/engine/access';
import { scopeManagers } from '@/features/rop-kanban/engine/kanban';
import { fetchChat, fetchTaskDetails, type BigChatMessage, type BigDealCard, type BigDealProduct, type BxTaskFull } from '@/features/big-deals-kanban/engine/taskDetails';
import type { BigTaskBrief } from '@/features/big-deals-kanban/engine/taskBrief';
import { dealStageNames, fetchNextActivities, loadNames, personOf } from '@/features/big-deals-kanban/engine/enrich';
import { clientOwns, clientScopeOf, clientTasks } from './clientTasks';
import { noteOf } from '@/features/big-deals-kanban/engine/taskNotes';
import { dealUrl as bigDealUrl } from '@/features/big-deals-kanban/engine/config';
import type { BigDealInfo, BigRelatedTask, BigTaskNote } from '@/features/big-deals-kanban/engine/types';
import { bx } from '@/lib/bitrix/notify';
import { read } from './createDeal';
import { REPEAT_PROJECT_GROUP_ID } from './config';
import type { ClientRef } from '@/features/client-module/engine/types';

export class TaskWindowError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

interface BxTask {
  id?: string; title?: string; status?: string; groupId?: string; ufCrmTask?: string[] | null;
  responsibleId?: string; createdBy?: string; auditors?: (string | number)[]; accomplices?: (string | number)[];
  chatId?: string | number | null; deadline?: string | null; createdDate?: string | null; description?: string | null;
}

export interface RepeatTaskAccess {
  taskId: number; dealId: number; title: string; status: string;
  responsibleId: string | null; createdById: string | null;
  auditors: string[]; accomplices: string[]; chatId: number | null;
  viewerId: string | null;
  /** Смотрящий — РОП исполнителя (исполнитель в его зоне и зона шире «только я»): может добавлять наблюдателей. */
  canManage: boolean;
  /** Задача как её отдал Битрикс (с описанием) — для разбора описания тем же кодом, что у больших. */
  raw: BxTask;
}

const ids = (v: unknown) => (Array.isArray(v) ? v.map(String).filter(x => /^\d+$/.test(x)) : []);

/** Задача видна сессии — её данные; иначе TaskWindowError (403/404). */
export async function repeatTaskForViewer(session: SessionUser, taskId: number): Promise<RepeatTaskAccess> {
  if (!hasPerm(session, 'section.repeat_kanban')) throw new TaskWindowError('Нет доступа к канбану повторных', 403);
  if (!Number.isInteger(taskId) || taskId <= 0) throw new TaskWindowError('Некорректная задача');
  const r = await read<{ task?: BxTask }>('tasks.task.get', {
    taskId, select: ['ID', 'TITLE', 'STATUS', 'GROUP_ID', 'UF_CRM_TASK', 'RESPONSIBLE_ID', 'CREATED_BY', 'AUDITORS', 'ACCOMPLICES', 'CHAT_ID', 'DEADLINE', 'CREATED_DATE', 'DESCRIPTION'],
  }).catch(e => { throw new TaskWindowError(`Битрикс не отдал задачу: ${e instanceof Error ? e.message : e}`, 502); });
  const t = r?.task;
  if (!t?.id) throw new TaskWindowError('Задача удалена в Битриксе', 404);
  if (Number(t.groupId) !== REPEAT_PROJECT_GROUP_ID) throw new TaskWindowError('Задача не из проекта «Повторные продажи»', 403);
  const viewerId = session.bitrixUserId ? String(session.bitrixUserId) : null;
  const responsibleId = t.responsibleId ? String(t.responsibleId) : null;
  const createdById = t.createdBy ? String(t.createdBy) : null;
  const auditors = ids(t.auditors), accomplices = ids(t.accomplices);
  const participant = !!viewerId && [responsibleId, createdById, ...auditors, ...accomplices].includes(viewerId);
  const scope = await ropScope(session);
  const managers = await scopeManagers(scope);
  const inZone = scope.full || (!!responsibleId && managers.some(m => m.id === responsibleId));
  if (!inZone && !participant) throw new TaskWindowError('Задача не в вашей зоне', 403);
  const dealId = Number((t.ufCrmTask ?? []).map(String).find(x => /^D_\d+$/.test(x))?.slice(2)) || 0;
  return {
    taskId, dealId, title: t.title ?? '', status: String(t.status ?? ''), responsibleId, createdById, auditors, accomplices,
    chatId: t.chatId ? Number(t.chatId) : null, viewerId,
    canManage: !scope.selfOnly && inZone && responsibleId !== viewerId,
    raw: t,
  };
}

export interface RepeatClientContacts {
  /** Все телефоны: сначала контакта сделки, потом компании; основной — первый. */
  phones: string[];
  contactId: number | null; companyId: number | null;
  contactName: string | null; companyName: string | null;
}

const crmWebhook = () => (process.env.BITRIX_WEBHOOK_URL_2 || process.env.BITRIX_WEBHOOK_URL || '').replace(/\/+$/, '');
type Ent = { result?: { PHONE?: { VALUE?: string }[]; NAME?: string; LAST_NAME?: string; SECOND_NAME?: string; TITLE?: string } } | null;

/** Клиент сделки: телефоны контакта и компании (п. 2 — «источник — контакт сделки, как в больших»). */
export async function dealContacts(dealId: number): Promise<RepeatClientContacts> {
  const out: RepeatClientContacts = { phones: [], contactId: null, companyId: null, contactName: null, companyName: null };
  const w = crmWebhook();
  if (!w || !dealId) return out;
  const d = await (bx(w, 'crm.deal.get', { id: dealId }) as Promise<{ result?: { CONTACT_ID?: string | null; COMPANY_ID?: string | null } }>).catch(() => null);
  out.contactId = Number(d?.result?.CONTACT_ID) || null;
  out.companyId = Number(d?.result?.COMPANY_ID) || null;
  const [c, k] = await Promise.all([
    out.contactId ? bx(w, 'crm.contact.get', { id: out.contactId }).catch(() => null) as Promise<Ent> : Promise.resolve(null),
    out.companyId ? bx(w, 'crm.company.get', { id: out.companyId }).catch(() => null) as Promise<Ent> : Promise.resolve(null),
  ]);
  const phones = (e: Ent) => (e?.result?.PHONE ?? []).map(p => String(p.VALUE ?? '').trim()).filter(Boolean);
  out.phones = [...new Set([...phones(c), ...phones(k)])].slice(0, 6);
  out.contactName = c?.result ? [c.result.NAME, c.result.SECOND_NAME, c.result.LAST_NAME].map(x => String(x ?? '').trim()).filter(Boolean).join(' ') || null : null;
  out.companyName = k?.result?.TITLE ? String(k.result.TITLE).trim() || null : null;
  return out;
}

/** Заказчик сделки задачи для звонков — компания, иначе контакт (как taskClientRef больших). */
export const clientRefOf = (c: RepeatClientContacts): ClientRef | null => (c.companyId ? `k${c.companyId}` : c.contactId ? `c${c.contactId}` : null);

export interface RepeatTaskDetails {
  taskId: number; dealId: number; status: string;
  /** Срок задачи по Битриксу (ISO) — карточка на доске может отставать. */
  deadlineAt: string | null;
  responsibleId: string | null; createdById: string | null; auditors: string[]; accomplices: string[];
  chat: BigChatMessage[];
  contacts: RepeatClientContacts;
  viewer: { id: string | null; canManage: boolean };
  /** Окно «как у больших» (владелец 04.12): сделка для шапки (стадия чипом, сумма, «с даты»), блоки «Сделка», «Задача»,
   *  «Товары» — тем же разбором, что у больших (fetchTaskDetails), задачи клиента (вкладки над чатом), заметка к карточке. */
  deal: BigDealInfo | null;
  dealCard: BigDealCard | null;
  dealProducts: BigDealProduct[] | null;
  brief: BigTaskBrief | null;
  related: BigRelatedTask[];
  note: BigTaskNote | null;
  /** Имена участников (Bitrix id → ФИО) — для наблюдателей и «@». */
  people: Record<string, string>;
}

type DealRowLite = { TITLE?: string; OPPORTUNITY?: string | number; STAGE_ID?: string; CATEGORY_ID?: string | number; DATE_CREATE?: string; MOVED_TIME?: string;
  ASSIGNED_BY_ID?: string | number; STAGE_SEMANTIC_ID?: string; CLOSED?: string; CONTACT_ID?: string | null; COMPANY_ID?: string | null };

async function dealInfoOf(dealId: number): Promise<BigDealInfo | null> {
  const w = crmWebhook();
  if (!w || !dealId) return null;
  const [r, names, next] = await Promise.all([
    (bx(w, 'crm.deal.get', { id: dealId }) as Promise<{ result?: DealRowLite }>).catch(() => null),
    dealStageNames().catch(() => new Map<string, { name: string; color: string | null }>()),
    // «Дело на» (собрание 07.12, п. 9) — то же определение, что у больших и отчётов (lib/reports/nextActivity.ts).
    fetchNextActivities([dealId]).catch(() => null),
  ]);
  const d = r?.result;
  if (!d) return null;
  const stageId = String(d.STAGE_ID ?? '');
  const sem = String(d.STAGE_SEMANTIC_ID ?? '');
  const assignedId = d.ASSIGNED_BY_ID ? String(d.ASSIGNED_BY_ID) : null;
  if (assignedId) await loadNames([assignedId]).catch(() => {});
  return {
    id: dealId, title: String(d.TITLE ?? ''), amount: Number(d.OPPORTUNITY) || 0, stageId,
    stageName: names.get(stageId)?.name ?? stageId, stageColor: names.get(stageId)?.color ?? null,
    categoryId: d.CATEGORY_ID != null ? Number(d.CATEGORY_ID) : null,
    createdAt: d.DATE_CREATE ? new Date(d.DATE_CREATE).toISOString() : null,
    stageAt: d.MOVED_TIME ? new Date(d.MOVED_TIME).toISOString() : null,
    closed: sem === 'S' ? 'won' : sem === 'F' ? 'lost' : null,
    assigned: personOf(assignedId),
    contactId: Number(d.CONTACT_ID) || null, companyId: Number(d.COMPANY_ID) || null,
    url: bigDealUrl(dealId),
    nextActivity: next ? next.get(dealId) ?? null : null,
  };
}

export async function repeatTaskDetails(session: SessionUser, taskId: number): Promise<RepeatTaskDetails> {
  const a = await repeatTaskForViewer(session, taskId);
  const full: BxTaskFull = { ...(a.raw as unknown as BxTaskFull), chatId: a.chatId };
  const contactsP = dealContacts(a.dealId);
  const [det, contacts, deal, rel, note] = await Promise.all([
    fetchTaskDetails(full, a.dealId || null).catch(e => { console.warn('[repeat task window] детали', e instanceof Error ? e.message : e); return null; }),
    contactsP,
    dealInfoOf(a.dealId).catch(() => null),
    relatedOf(a, contactsP).catch(e => { console.warn('[repeat task window] задачи клиента', e instanceof Error ? e.message : e); return [] as BigRelatedTask[]; }),
    noteOf(taskId).catch(() => null),
  ]);
  const ppl = [a.responsibleId, a.createdById, ...a.auditors, ...a.accomplices].filter((x): x is string => !!x);
  await loadNames(ppl).catch(() => {});
  const people: Record<string, string> = {};
  for (const id of ppl) { const p = personOf(id); if (p && !p.name.startsWith('#')) people[id] = p.name; }
  return {
    taskId, dealId: a.dealId, status: a.status, deadlineAt: a.raw.deadline ? new Date(a.raw.deadline).toISOString() : null, responsibleId: a.responsibleId, createdById: a.createdById,
    auditors: a.auditors, accomplices: a.accomplices, chat: det?.chat ?? [], contacts, viewer: { id: a.viewerId, canManage: a.canManage },
    deal, dealCard: det?.dealCard ?? null, dealProducts: det?.dealProducts ?? null, brief: det?.brief ?? null,
    related: rel,
    note, people,
  };
}

/** Клиент задачи повторки (контакт/компания сделки, без сделки — из привязки задачи) и его сделки. */
async function scopeOf(a: RepeatTaskAccess, contacts?: Promise<RepeatClientContacts>) {
  const c = a.dealId ? await (contacts ?? dealContacts(a.dealId)) : { contactId: null, companyId: null };
  return clientScopeOf(a.dealId, c, a.raw.ufCrmTask);
}
/** Вкладки над чатом — все задачи клиента (clientTasks.ts), кроме самой задачи. */
async function relatedOf(a: RepeatTaskAccess, contacts: Promise<RepeatClientContacts>): Promise<BigRelatedTask[]> {
  return clientTasks(await scopeOf(a, contacts), a.taskId);
}

/** Связанная задача читается из окна повторки, только если она привязана к сущности того же клиента
 *  (его контакт, компания или сделка — clientOwns), не шире. */
export async function relatedForViewer(session: SessionUser, taskId: number, relId: number): Promise<{ chat: BigChatMessage[] | null; description: string; descriptionBb: string; viewerId: string | null }> {
  const a = await repeatTaskForViewer(session, taskId);
  if (!Number.isInteger(relId) || relId <= 0 || relId === taskId) throw new TaskWindowError('Некорректная задача');
  const r = await read<{ task?: BxTask }>('tasks.task.get', { taskId: relId, select: ['ID', 'UF_CRM_TASK', 'DESCRIPTION', 'CHAT_ID'] })
    .catch(e => { throw new TaskWindowError(`Битрикс не отдал задачу: ${e instanceof Error ? e.message : e}`, 502); });
  const t = r?.task;
  if (!t?.id) throw new TaskWindowError('Задача не найдена в Битриксе', 404);
  if (!(await clientOwns(await scopeOf(a), t.ufCrmTask))) throw new TaskWindowError('Задача не по этому клиенту', 403);
  const chat = t.chatId ? await fetchChat(Number(t.chatId)).catch(() => null) : null;
  const raw = String(t.description ?? '');
  return { chat, description: raw.replace(/\[[^\]]+\]/g, '').trim().slice(0, 3000), descriptionBb: raw.slice(0, 12000), viewerId: a.viewerId };
}

// Окно задачи канбана повторных (ТЗ 03.12 «удобство как в больших чеках», п. 1–3): чат задачи целиком, телефоны
// клиента, участники — свежим чтением Битрикса при открытии окна (на доску не влияет).
// Доступ (п. 2: «номер — ПДн, виден только тем, кому видна задача, права те же, что у шторки больших»):
// задача проекта «Повторные продажи» И (исполнитель — в зоне смотрящего (ropScope) ИЛИ смотрящий — участник задачи).
// Чтение — вебхуком (read), как у приёмки; записи здесь нет.
import type { SessionUser } from '@/lib/auth/session';
import { hasPerm } from '@/lib/auth/perms';
import { ropScope } from '@/features/tv/engine/access';
import { scopeManagers } from '@/features/rop-kanban/engine/kanban';
import { fetchChat, type BigChatMessage } from '@/features/big-deals-kanban/engine/taskDetails';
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
  chatId?: string | number | null; deadline?: string | null; createdDate?: string | null;
}

export interface RepeatTaskAccess {
  taskId: number; dealId: number; title: string; status: string;
  responsibleId: string | null; createdById: string | null;
  auditors: string[]; accomplices: string[]; chatId: number | null;
  viewerId: string | null;
  /** Смотрящий — РОП исполнителя (исполнитель в его зоне и зона шире «только я»): может добавлять наблюдателей. */
  canManage: boolean;
}

const ids = (v: unknown) => (Array.isArray(v) ? v.map(String).filter(x => /^\d+$/.test(x)) : []);

/** Задача видна сессии — её данные; иначе TaskWindowError (403/404). */
export async function repeatTaskForViewer(session: SessionUser, taskId: number): Promise<RepeatTaskAccess> {
  if (!hasPerm(session, 'section.repeat_kanban')) throw new TaskWindowError('Нет доступа к канбану повторных', 403);
  if (!Number.isInteger(taskId) || taskId <= 0) throw new TaskWindowError('Некорректная задача');
  const r = await read<{ task?: BxTask }>('tasks.task.get', {
    taskId, select: ['ID', 'TITLE', 'STATUS', 'GROUP_ID', 'UF_CRM_TASK', 'RESPONSIBLE_ID', 'CREATED_BY', 'AUDITORS', 'ACCOMPLICES', 'CHAT_ID', 'DEADLINE', 'CREATED_DATE'],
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
  responsibleId: string | null; createdById: string | null; auditors: string[]; accomplices: string[];
  chat: BigChatMessage[];
  contacts: RepeatClientContacts;
  viewer: { id: string | null; canManage: boolean };
}

export async function repeatTaskDetails(session: SessionUser, taskId: number): Promise<RepeatTaskDetails> {
  const a = await repeatTaskForViewer(session, taskId);
  const [chat, contacts] = await Promise.all([
    a.chatId ? fetchChat(a.chatId).catch(e => { console.warn('[repeat task window] чат', e instanceof Error ? e.message : e); return [] as BigChatMessage[]; }) : Promise.resolve([] as BigChatMessage[]),
    dealContacts(a.dealId),
  ]);
  return {
    taskId, dealId: a.dealId, status: a.status, responsibleId: a.responsibleId, createdById: a.createdById,
    auditors: a.auditors, accomplices: a.accomplices, chat, contacts, viewer: { id: a.viewerId, canManage: a.canManage },
  };
}

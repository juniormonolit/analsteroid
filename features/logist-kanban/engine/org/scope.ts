// Видимость задач-запросов логистам — ОДНА функция для доски, карточки, действий, вкладки сделки и ЛК
// (спека v2, LOGIST_REQUESTS_SPEC.md «v2 (04.12)»). Контракт фиксирован оркестратором: сигнатуры не менять
// без правки спеки. Реализацию (оргструктура логистики: посев из Битрикса + ручные правки) делает сессия «Оргструктура»;
// до неё — заглушка поверх старых очередей черновика (logist_queues/logist_queue_members) и зоны РОПа.
import type { SessionUser } from '@/lib/auth/session';
import { buildActor } from '../requests/actor';
import { systemDb } from '@/lib/db/clients';

export interface LogistScope {
  /** bitrix id смотрящего (null — нет привязки к Битриксу: видит только то, что даёт all). */
  me: string | null;
  /** Руководитель логистики / админ / супер-админ — видит все задачи 29 проектов. */
  all: boolean;
  /** Проекты (group_id), задачи которых видны целиком: свои проекты логиста + проекты под его руководством. */
  groupIds: Set<number>;
  /** Исполнители (логисты), чьи задачи видны: сам + подчинённые по оргструктуре логистики. */
  logistIds: Set<string>;
  /** Постановщики (менеджеры), чьи задачи видны: сам + зона РОПа/директора (иерархия продаж). 'all' — все. */
  managerIds: Set<string> | 'all';
  /** Работает как логист (может брать/отвечать) — есть хотя бы один свой проект или он исполнитель. */
  isLogist: boolean;
  /** Руководитель логистов (переназначать, общие шаблоны, оргструктура своих). */
  isLogistLead: boolean;
}

export interface ScopedTask {
  groupId: number | null;
  responsibleId: string | null;
  createdBy: string | null;
  /** Соисполнители и наблюдатели — видят задачу всегда. */
  accomplices?: string[];
  auditors?: string[];
}

export function canSeeTask(s: LogistScope, t: ScopedTask): boolean {
  if (s.all) return true;
  const me = s.me;
  if (me && (t.responsibleId === me || t.createdBy === me || t.accomplices?.includes(me) || t.auditors?.includes(me))) return true;
  if (t.groupId != null && s.groupIds.has(t.groupId)) return true;
  if (t.responsibleId && s.logistIds.has(t.responsibleId)) return true;
  if (t.createdBy && (s.managerIds === 'all' || s.managerIds.has(t.createdBy))) return true;
  return false;
}

/** ЗАГЛУШКА до сессии «Оргструктура»: очереди черновика → проекты, зона РОПа → менеджеры. */
export async function logistScope(session: SessionUser): Promise<LogistScope> {
  const a = await buildActor(session);
  const me = a.bitrixId ?? null;
  let groupIds = new Set<number>();
  if (a.queueIds.size) {
    const r = await systemDb().query<{ group_id: number }>(
      'SELECT group_id FROM logist_queues WHERE id = ANY($1::int[])', [[...a.queueIds]]);
    groupIds = new Set(r.rows.map(x => Number(x.group_id)));
  }
  const managerIds: Set<string> | 'all' = a.zone === 'all' ? 'all' : new Set([...a.zone, ...(me ? [me] : [])]);
  return {
    me, all: a.canManage, groupIds, logistIds: new Set(me ? [me] : []), managerIds,
    isLogist: groupIds.size > 0, isLogistLead: a.canManage || a.leadQueueIds.size > 0,
  };
}

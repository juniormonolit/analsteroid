// Видимость задач-запросов логистам — ОДНА функция для доски, карточки, действий, вкладки сделки и ЛК
// (спека v2, LOGIST_REQUESTS_SPEC.md «v2 (04.12)»). Контракт фиксирован оркестратором: сигнатуры не менять
// без правки спеки. Реализация — оргструктура логистики (миграция 313): посев из Битрикса + ручные правки (ручное главнее),
// см. model.ts. Менеджеры/РОПы/директора — существующая иерархия продаж (ropScope → scopeManagers).
// Пока оргструктура пуста (миграция не накатана или посева ещё не было) — фолбэк на очереди черновика (logist_queue_members).
import type { SessionUser } from '@/lib/auth/session';
import { ropScope } from '@/features/tv/engine/access';
import { scopeManagers } from '@/features/rop-kanban/engine/kanban';
import { buildActor, canManageLogistKanban } from '../requests/actor';
import { systemDb } from '@/lib/db/clients';
import { orgScopeFor } from './model';
import { loadOrgCached } from './repo';

export interface LogistScope {
  /** bitrix id смотрящего (null — нет привязки к Битриксу: видит только то, что даёт all). */
  me: string | null;
  /** Руководитель логистики / админ / супер-админ — видит все задачи 29 проектов. */
  all: boolean;
  /** Проекты (group_id), задачи которых видны целиком — только руководителю логистов (его проекты); рядовому логисту пусто (04.12). */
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

// Кэш в рамках запроса: getSession() отдаёт один объект на запрос — ключ WeakMap; оргструктура — кэш процесса (repo.ts).
const perSession = new WeakMap<SessionUser, Promise<LogistScope>>();

export function logistScope(session: SessionUser): Promise<LogistScope> {
  let p = perSession.get(session);
  if (!p) {
    p = computeScope(session);
    perSession.set(session, p);
    p.catch(() => perSession.delete(session));
  }
  return p;
}

/** Зона продаж: сам + менеджеры зоны РОПа/директора. Ошибка иерархии — только сам (не «всё»). */
async function salesManagers(session: SessionUser, me: string | null): Promise<Set<string> | 'all'> {
  const out = new Set<string>(me ? [me] : []);
  try {
    const scope = await ropScope(session);
    if (scope.full) return 'all';
    if (!scope.selfOnly) for (const m of await scopeManagers(scope)) out.add(m.id);
  } catch (e) {
    console.warn('[logist-org] зона РОПа недоступна:', e instanceof Error ? e.message : e);
  }
  return out;
}

async function computeScope(session: SessionUser): Promise<LogistScope> {
  const me = session.bitrixUserId ?? null;
  const admin = canManageLogistKanban(session);
  const snap = await loadOrgCached();

  if (!snap || snap.empty) return legacyScope(session);

  const part = orgScopeFor(snap.org, me);
  const all = admin || part.all;
  const lead = all || part.isLogistLead;
  return {
    me,
    all,
    // Владелец 04.12: «каждый видит только свои задачи, руководители — задачи подчинённых». Проект целиком —
    // только руководителю логистов; рядовой логист видит свои (исполнитель/соисполнитель/наблюдатель), не коллег.
    groupIds: lead ? part.groupIds : new Set<number>(),
    logistIds: part.logistIds,
    managerIds: all ? 'all' : await salesManagers(session, me),
    isLogist: part.isLogist,
    isLogistLead: all || part.isLogistLead,
  };
}

/** Фолбэк до первого посева: очереди черновика → проекты, зона РОПа → менеджеры (поведение прежней заглушки). */
async function legacyScope(session: SessionUser): Promise<LogistScope> {
  const a = await buildActor(session);
  const me = a.bitrixId ?? null;
  let groupIds = new Set<number>();
  if (a.queueIds.size) {
    const r = await systemDb().query<{ group_id: number }>(
      'SELECT group_id FROM logist_queues WHERE id = ANY($1::int[])', [[...a.queueIds]]);
    groupIds = new Set(r.rows.map(x => Number(x.group_id)));
  }
  const managerIds: Set<string> | 'all' = a.canManage || a.zone === 'all' ? 'all' : new Set([...a.zone, ...(me ? [me] : [])]);
  const lead = a.canManage || a.leadQueueIds.size > 0;
  return {
    me, all: a.canManage, groupIds: lead ? groupIds : new Set<number>(), logistIds: new Set(me ? [me] : []), managerIds,
    isLogist: groupIds.size > 0, isLogistLead: lead,
  };
}

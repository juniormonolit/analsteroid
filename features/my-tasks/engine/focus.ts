// «Фокус» — очередь внимания одного сотрудника (MY_TASKS_SPEC.md, «Фокус»). Чистые функции: раскладка по секциям,
// ранжирование, светофор «Отдела» и проверки видимости. Без БД — покрыто scripts/assert-my-tasks.ts.
//
// Секции (одна задача — ровно в одной, порядок проверки сверху вниз):
//   Завалы — я исполнитель, просрочено > 30 дней (амнистия, решение владельца №2: без эскалации, свёрнуто);
//            и «ждёт моей приёмки» дольше 30 дней (та же амнистия, правка владельца 21.12: 144 приёмки с марта — шум);
//   Горит — я исполнитель, срок прошёл;
//   Сегодня — я исполнитель, срок сегодня (МСК); показываем 7, остальное «ещё N»;
//   Ждут меня — я постановщик и задача ждёт контроля (приёмка) | я исполнитель и задачу ещё не принял (статус «новая»);
//   Я поставил — ждут других — я постановщик, исполнитель другой, задача открыта; сверху зависшие;
//   Я помогаю — я соисполнитель (правка владельца 21.12: «Горит 7» было целиком из чужих задач, где он соисполнитель),
//               свёрнуто, НЕ горит и не красит светофор;
//   Позже — остальное моё открытое (срок позже, без срока, отложенные), свёрнуто.
// Наблюдатель — только во вкладке «Список». Закрытые — только поиском в «Списке».
import type { SessionScope } from '@/lib/org/sessionScope';
import {
  BX_STATUS, type DeptRow, type FocusItem, type FocusSection, type FocusSectionKey, type Light, type MyRole, type MyTask,
} from './types';

const DAY = 86_400_000;
const MSK_OFFSET = 3 * 3600_000;
export const BACKLOG_DAYS = 30;
/** «Ждёт моей приёмки» дольше стольких дней (по последнему движению задачи) — в «Завалы». */
export const ACCEPT_BACKLOG_DAYS = 30;
export const TODAY_VISIBLE = 7;
/** «Без движения» у задач, поставленных мной: столько дней без изменений — зависла. */
export const STALE_DAYS = 3;

const OPEN = new Set<number>([BX_STATUS.NEW, BX_STATUS.PENDING, BX_STATUS.IN_PROGRESS, BX_STATUS.DEFERRED]);
/** Открыта для исполнителя (работа на нём): без «ждёт контроля» и отложенных. */
const ACTIVE = new Set<number>([BX_STATUS.NEW, BX_STATUS.PENDING, BX_STATUS.IN_PROGRESS]);

export const isOpenStatus = (s: number) => OPEN.has(s) || s === BX_STATUS.WAITING_CONTROL;

/** Конец сегодняшнего дня по Москве (мс). */
export function mskDayEnd(now: number): number {
  const local = now + MSK_OFFSET;
  return Math.floor(local / DAY) * DAY + DAY - MSK_OFFSET;
}

/** Все роли смотрящего в задаче. */
export function rolesOf(t: MyTask, me: string): MyRole[] {
  const out: MyRole[] = [];
  if (t.responsibleId === me) out.push('responsible');
  if (t.accomplices.includes(me)) out.push('accomplice');
  if (t.creatorId === me) out.push('creator');
  if (t.auditors.includes(me)) out.push('auditor');
  return out;
}

/** Просрочка в целых днях (срок прошёл хотя бы на минуту — 1 день); 0 — не просрочена или нет срока. */
export function overdueDays(t: MyTask, now: number): number {
  if (!t.deadline) return 0;
  const d = Date.parse(t.deadline);
  if (!Number.isFinite(d) || d >= now) return 0;
  return Math.max(1, Math.ceil((now - d) / DAY));
}

/** Порядок внутри секции: просрочка → срок → важность → сумма сделки → номер. */
export function rankCompare(a: MyTask, b: MyTask, now: number): number {
  const oa = overdueDays(a, now) > 0 ? 1 : 0, ob = overdueDays(b, now) > 0 ? 1 : 0;
  if (oa !== ob) return ob - oa;
  const da = a.deadline ? Date.parse(a.deadline) : Infinity, db = b.deadline ? Date.parse(b.deadline) : Infinity;
  if (da !== db) return da < db ? -1 : 1;
  if (a.priority !== b.priority) return b.priority - a.priority;
  const sa = a.dealAmount ?? -1, sb = b.dealAmount ?? -1;
  if (sa !== sb) return sb - sa;
  return a.id - b.id;
}

/** «Я поставил»: сверху зависшие — просроченные, потом без движения дольше STALE_DAYS, потом по сроку. */
function delegatedCompare(a: MyTask, b: MyTask, now: number): number {
  const score = (t: MyTask) => (overdueDays(t, now) > 0 ? 2 : 0) + (isStale(t, now) ? 1 : 0);
  const d = score(b) - score(a);
  return d || rankCompare(a, b, now);
}

/** Сколько дней задача без движения (последнее изменение или комментарий; нет — срок, создание). */
export function idleDays(t: MyTask, now: number): number {
  const at = t.changedAt ?? t.deadline ?? t.createdAt;
  const ms = at ? Date.parse(at) : NaN;
  return Number.isFinite(ms) && ms < now ? Math.floor((now - ms) / DAY) : 0;
}

export function isStale(t: MyTask, now: number): boolean {
  if (!t.changedAt) return false;
  return now - Date.parse(t.changedAt) > STALE_DAYS * DAY;
}

const plural = (n: number, one: string, few: string, many: string) => {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};
export const daysText = (n: number) => `${n} ${plural(n, 'день', 'дня', 'дней')}`;

/** В какую секцию «Фокуса» попадает задача для смотрящего; null — не в «Фокусе» (наблюдатель, закрытая). */
export function sectionOf(t: MyTask, me: string, now: number): { key: FocusSectionKey; item: FocusItem } | null {
  const roles = rolesOf(t, me);
  const doer = roles.includes('responsible');
  const role: MyRole = roles[0] ?? 'auditor';
  const od = overdueDays(t, now);
  const mk = (key: FocusSectionKey, reason: string, action: FocusItem['action']) =>
    ({ key, item: { task: t, role, reason, overdueDays: od, action } });

  // Соисполнитель (и не исполнитель): отдельная свёрнутая группа, без «Горит».
  if (!doer && roles.includes('accomplice') && (ACTIVE.has(t.status) || t.status === BX_STATUS.DEFERRED) && !roles.includes('creator')) {
    return mk('helping', od > 0 ? `у исполнителя просрочено ${daysText(od)}` : t.deadline ? 'помогаю' : 'помогаю, без срока', 'Открыть');
  }
  if (doer && ACTIVE.has(t.status)) {
    if (od > BACKLOG_DAYS) return mk('backlog', `просрочено ${daysText(od)}`, 'Открыть');
    if (od > 0) return mk('burning', `просрочено ${daysText(od)}`, t.status === BX_STATUS.NEW ? 'Принять' : 'Сделал');
    if (t.deadline && Date.parse(t.deadline) <= mskDayEnd(now)) return mk('today', 'на сегодня', t.status === BX_STATUS.NEW ? 'Принять' : 'Сделал');
    if (t.status === BX_STATUS.NEW && roles.includes('responsible')) return mk('waiting', 'новая — ещё не принята', 'Принять');
    return mk('later', t.deadline ? 'срок позже' : 'без срока', 'Сделал');
  }
  if (roles.includes('creator') && t.status === BX_STATUS.WAITING_CONTROL && t.responsibleId !== me) {
    const idle = idleDays(t, now);
    if (idle > ACCEPT_BACKLOG_DAYS) return mk('backlog', `ждёт вашей приёмки ${daysText(idle)}`, 'Принять работу');
    return mk('waiting', 'сдана — ждёт вашей приёмки', 'Принять работу');
  }
  if (doer && t.status === BX_STATUS.DEFERRED) return mk('later', 'отложена', 'Открыть');
  if ((doer || roles.includes('accomplice')) && t.status === BX_STATUS.WAITING_CONTROL) return null; // сдал — ждёт постановщика, работа не на мне
  if (roles.includes('creator') && t.responsibleId !== me && OPEN.has(t.status)) {
    const why = od > 0 ? `у исполнителя просрочено ${daysText(od)}` : isStale(t, now) ? `без движения больше ${daysText(STALE_DAYS)}` : 'в работе у исполнителя';
    return { key: 'delegated', item: { task: t, role: 'creator', reason: why, overdueDays: od, action: 'Открыть' } };
  }
  return null;
}

const SECTION_META: Record<FocusSectionKey, { title: string; visible: number | null; collapsed: boolean }> = {
  burning: { title: 'Горит', visible: null, collapsed: false },
  today: { title: 'Сегодня', visible: TODAY_VISIBLE, collapsed: false },
  waiting: { title: 'Ждут меня', visible: null, collapsed: false },
  delegated: { title: 'Я поставил — ждут других', visible: 10, collapsed: false },
  helping: { title: 'Я помогаю (соисполнитель)', visible: null, collapsed: true },
  later: { title: 'Позже', visible: null, collapsed: true },
  backlog: { title: 'Завалы (старше 30 дней)', visible: null, collapsed: true },
};
export const SECTION_ORDER: FocusSectionKey[] = ['burning', 'today', 'waiting', 'delegated', 'helping', 'later', 'backlog'];

export function buildFocus(tasks: MyTask[], me: string, now: number): FocusSection[] {
  const by = new Map<FocusSectionKey, FocusItem[]>(SECTION_ORDER.map(k => [k, []]));
  for (const t of tasks) {
    const s = sectionOf(t, me, now);
    if (s) by.get(s.key)!.push(s.item);
  }
  return SECTION_ORDER.map(key => {
    const items = by.get(key)!;
    items.sort((a, b) => key === 'delegated' ? delegatedCompare(a.task, b.task, now) : rankCompare(a.task, b.task, now));
    return { key, ...SECTION_META[key], items };
  });
}

// ── «Отдел»: светофор «тонет» ────────────────────────────────────────────────────────────────────────────────────
// Красный — 10+ горящих или самая старая горящая просрочка ≥ 3 дней (те же пороги, что у эскалации директору,
// решение №5); жёлтый — есть горящие; зелёный — нет. Завалы (> 30 дней) на цвет не влияют — амнистия.
export const RED_BURNING = 10;
export const RED_OLDEST_DAYS = 3;

export function lightOf(r: Pick<DeptRow, 'burning' | 'oldestBurningDays'>): Light {
  if (r.burning >= RED_BURNING || (r.burning > 0 && r.oldestBurningDays >= RED_OLDEST_DAYS)) return 'red';
  return r.burning > 0 ? 'yellow' : 'green';
}

/** Счётчики «Отдела» для одного человека по его задачам (он исполнитель/соисполнитель/постановщик). */
export function deptCounts(tasks: MyTask[], me: string, now: number): Omit<DeptRow, 'id' | 'name' | 'deptName' | 'movesByExecutor30d' | 'light' | 'todayTasks' | 'closedWeek'> {
  let open = 0, burning = 0, backlog = 0, oldest = 0, waitingControl = 0, toAccept = 0;
  for (const t of tasks) {
    const roles = rolesOf(t, me);
    const doer = roles.includes('responsible'); // соисполнитель не горит (правка владельца 21.12)
    if (doer && ACTIVE.has(t.status)) {
      open++;
      const od = overdueDays(t, now);
      if (od > BACKLOG_DAYS) backlog++;
      else if (od > 0) { burning++; oldest = Math.max(oldest, od); }
    }
    if (roles.includes('responsible') && t.status === BX_STATUS.WAITING_CONTROL) waitingControl++;
    if (roles.includes('creator') && t.responsibleId !== me && t.status === BX_STATUS.WAITING_CONTROL && idleDays(t, now) <= ACCEPT_BACKLOG_DAYS) toAccept++;
  }
  return { open, burning, backlog, oldestBurningDays: oldest, waitingControl, toAccept };
}

// ── Видимость (решение владельца №9) ─────────────────────────────────────────────────────────────────────────────
/** Чей «Фокус»/«Все» можно открыть: свой — всегда; чужой — только в зоне руководителя (getSessionScope/canSeeManager). */
export function canViewPerson(scope: SessionScope, viewerBx: string | null, personBx: string): boolean {
  if (viewerBx && viewerBx === personBx) return true;
  if (scope.kind === 'all') return true;
  return scope.managerIds.has(personBx);
}

/** Задачу можно открыть, если смотрящий в ней участвует или любой её участник — в зоне смотрящего
 *  (руководитель видит у подчинённого ВСЕ задачи, в любой роли). */
export function canViewTask(scope: SessionScope, viewerBx: string | null, t: Pick<MyTask, 'responsibleId' | 'creatorId' | 'accomplices' | 'auditors'>): boolean {
  if (scope.kind === 'all') return true;
  const people = [t.responsibleId, t.creatorId, ...t.accomplices, ...t.auditors].filter((x): x is string => !!x);
  if (viewerBx && people.includes(viewerBx)) return true;
  return people.some(p => scope.managerIds.has(p));
}

/** Есть ли у смотрящего вкладка «Отдел»: зона шире себя. */
export function hasDeptView(scope: SessionScope, viewerBx: string | null): boolean {
  if (scope.kind === 'all') return true;
  if (scope.kind === 'self') return [...scope.managerIds].some(id => id !== viewerBx);
  return true;
}

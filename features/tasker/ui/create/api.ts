// Клиентские обёртки над API Задачника для формы постановки (сессия C).
// Контракт — features/tasker/types.ts / ai_docs/fresh_docs/TASKER_SPEC.md.
import type {
  TaskerCreateRequest, TaskerCreateResponse, TaskerCreatorsResponse, TaskerCustomersResponse, TaskerManagerOption, TaskerManagersResponse, TaskerMetricsResponse,
  TaskerDealCreateRequest, TaskerDealPreviewResponse, TaskerDealTaskStatusResponse, TaskerPeriod, TaskerSessionsResponse, TaskerSnapshotResponse, TaskerTemplatesResponse,
} from '@/features/tasker/types';

export class TaskerApiError extends Error {
  constructor(message: string, public status: number, public code?: string) { super(message); }
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new TaskerApiError(body?.error ?? `Ошибка ${res.status}`, res.status, body?.code);
  }
  return body as T;
}

const json = (body: unknown): RequestInit => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

export const fetchMetrics = () => call<TaskerMetricsResponse>('/api/tasker/metrics');

export const fetchTemplates = (metricId: string) =>
  call<TaskerTemplatesResponse>(`/api/tasker/templates?metricId=${encodeURIComponent(metricId)}`);

export const fetchSnapshot = (managerIds: number[], metricId: string, period: TaskerPeriod) =>
  call<TaskerSnapshotResponse>('/api/tasker/snapshot', json({ managerIds, metricId, period }));

export const fetchCustomers = (managerId: number) =>
  call<TaskerCustomersResponse>(`/api/tasker/customers?managerId=${managerId}`);

export const fetchSessions = (metricId: string, from: string, to: string) =>
  call<TaskerSessionsResponse>(`/api/tasker/sessions?${new URLSearchParams({ metricId, from, to })}`);

export const fetchCreators = (managerIds: number[]) =>
  call<TaskerCreatorsResponse>(`/api/tasker/creators?managerIds=${managerIds.join(',')}`);

/** Товарные группы (шкала kc) — выбор «материалы по товарной группе» без готовой темы. Ошибка → []. */
export async function fetchProductGroups(): Promise<{ id: string; name: string }[]> {
  const res = await fetch('/api/tasker/product-groups');
  if (!res.ok) return [];
  const body = await res.json().catch(() => null);
  return Array.isArray(body?.groups) ? body.groups : [];
}

// _activity.path — страница, откуда поставлена задача (журнал «Большого брата»: origin задачи; роут вырезает поле до движка).
const withOrigin = <T extends object>(req: T) => ({ ...req, _activity: { path: typeof window !== 'undefined' ? window.location.pathname : null } });

export const createTasks = (req: TaskerCreateRequest) =>
  call<TaskerCreateResponse>('/api/tasker/tasks', json(withOrigin(req)));

/** Кому можно ставить задачи (GET /api/tasker/managers). Ошибка/404 (эндпоинт ещё не
 *  выкачен) → null: форма берёт список из пропсов (строки отчёта, менеджер карточки). */
export async function fetchAssignableManagers(): Promise<TaskerManagerOption[] | null> {
  const res = await fetch('/api/tasker/managers');
  if (!res.ok) return null;
  const body = (await res.json().catch(() => null)) as TaskerManagersResponse | null;
  return Array.isArray(body?.managers) ? body.managers : null;
}

/** Ближайшие обучения (сессия D). Форма ответа ещё не зафиксирована в types.ts —
 *  читаем терпимо: { events | trainings | items } с id/title/startsAt. Нет эндпоинта → null
 *  (поле «Записать на обучение» скрыто). */
export interface TrainingOption {
  id: number; title: string; startsAt: string; place?: string | null;
  /** Для «Теории» со своим временем: занятие на это же время и тему — менеджер попадёт в группу. */
  durationMin: number; metricIds: string[]; capacity: number | null; enrolledCount: number;
}
export async function fetchUpcomingTrainings(): Promise<TrainingOption[] | null> {
  const res = await fetch('/api/tasker/trainings?upcoming=1');
  if (!res.ok) return null;
  const body = await res.json().catch(() => null);
  const list: unknown = Array.isArray(body) ? body : body?.events ?? body?.trainings ?? body?.items;
  if (!Array.isArray(list)) return null;
  const now = Date.now();
  return list
    .map((e: Record<string, unknown>) => ({
      id: Number(e.id),
      title: String(e.title ?? e.topic ?? 'Обучение'),
      startsAt: String(e.startsAt ?? e.starts_at ?? ''),
      place: (e.place as string | null | undefined) ?? null,
      durationMin: Number(e.durationMin ?? 45),
      metricIds: Array.isArray(e.metricIds) ? (e.metricIds as unknown[]).map(String) : [],
      capacity: e.capacity == null ? null : Number(e.capacity),
      enrolledCount: Number(e.enrolledCount ?? 0),
    }))
    .filter(e => Number.isFinite(e.id) && e.startsAt && new Date(e.startsAt).getTime() >= now && !(e as { cancelled?: boolean }).cancelled)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
    .slice(0, 30);
}

// ── Задачи по сделке (миграция 289) ──
export const fetchDealPreview = (dealIds: number[]) =>
  call<TaskerDealPreviewResponse>(`/api/tasker/deal-tasks?dealIds=${dealIds.join(',')}`);

/** Отметка «задача уже стоит» по сделкам (DealsTable). null — нет права / ошибка: кнопка остаётся «Поставить задачу». */
export async function fetchDealTaskStatus(dealIds: number[]): Promise<TaskerDealTaskStatusResponse | null> {
  const res = await fetch(`/api/tasker/deal-tasks/status?dealIds=${dealIds.join(',')}`);
  return res.ok ? (res.json() as Promise<TaskerDealTaskStatusResponse>) : null;
}

export const createDealTasks = (req: TaskerDealCreateRequest) =>
  call<TaskerCreateResponse>('/api/tasker/deal-tasks', json(withOrigin(req)));

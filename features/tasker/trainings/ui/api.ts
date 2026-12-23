import type {
  TrainingClosure, TrainingClosureInput, TrainingClosuresResponse,
  TrainingAssembleRequest, TrainingAssembleResponse, TrainingEventInput, TrainingEventResponse, TrainingSlotsResponse,
  TrainingSlotsSaveRequest, TrainingSuggestRequest, TrainingSuggestResponse,
} from '../types';

export const TRAININGS_KEY = ['tasker-trainings'] as const;

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...init?.headers } });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error((body as { error?: string } | null)?.error ?? `Ошибка ${res.status}`);
  return body as T;
}

export const getJson = <T,>(url: string) => call<T>(url);

export const createTraining = (input: TrainingEventInput) =>
  call<TrainingEventResponse>('/api/tasker/trainings', { method: 'POST', body: JSON.stringify(input) });

export const updateTraining = (id: number, input: Partial<TrainingEventInput>) =>
  call<TrainingEventResponse>(`/api/tasker/trainings/${id}`, { method: 'PATCH', body: JSON.stringify(input) });

export const cancelTraining = (id: number) =>
  call<TrainingEventResponse>(`/api/tasker/trainings/${id}`, { method: 'DELETE' });

export const enrollManager = (id: number, managerId: number, goalMetricIds?: string[], goalNote?: string) =>
  call<TrainingEventResponse>(`/api/tasker/trainings/${id}/enroll`, {
    method: 'POST', body: JSON.stringify({ managerId, goalMetricIds, goalNote: goalNote?.trim() || null }),
  });

export const setAttendance = (id: number, managerId: number, attended: boolean | null) =>
  call<TrainingEventResponse>(`/api/tasker/trainings/${id}/attendance`, { method: 'POST', body: JSON.stringify({ managerId, attended }) });

export const setTrainerFeedback = (id: number, managerId: number, feedback: string) =>
  call<TrainingEventResponse>(`/api/tasker/trainings/${id}/attendance`, { method: 'POST', body: JSON.stringify({ managerId, feedback }) });

export const unenrollManager = (id: number, managerId: number) =>
  call<TrainingEventResponse>(`/api/tasker/trainings/${id}/enroll`, { method: 'DELETE', body: JSON.stringify({ managerId }) });

export const approveTraining = (id: number) =>
  call<TrainingEventResponse & { sent: number }>(`/api/tasker/trainings/${id}/approve`, { method: 'POST' });

export const repeatTraining = (id: number, startsAt: string, managerIds: number[]) =>
  call<TrainingEventResponse & { failed: { managerId: number; reason: string }[] }>(`/api/tasker/trainings/${id}/repeat`, {
    method: 'POST', body: JSON.stringify({ startsAt, managerIds }),
  });

export const resyncTraining = (id: number) =>
  call<TrainingEventResponse>(`/api/tasker/trainings/${id}/sync`, { method: 'POST' });

export const SLOTS_KEY = ['tasker-training-slots'] as const;
export const QUEUE_KEY = ['tasker-training-queue'] as const;

export const saveSlots = (req: TrainingSlotsSaveRequest) =>
  call<TrainingSlotsResponse>('/api/tasker/trainings/slots', { method: 'PUT', body: JSON.stringify(req) });

export const suggestSlots = (req: TrainingSuggestRequest) =>
  call<TrainingSuggestResponse>('/api/tasker/trainings/queue/suggest', { method: 'POST', body: JSON.stringify(req) });

export const assembleTraining = (req: TrainingAssembleRequest) =>
  call<TrainingAssembleResponse>('/api/tasker/trainings/queue/assemble', { method: 'POST', body: JSON.stringify(req) });

/** Менеджер уже был на занятии по теме — закрыть задачу «Теория» как выполненную (тренер). */
export const closeQueueAsTrained = (taskId: number) =>
  call<{ ok: true; warning: string | null }>('/api/tasker/trainings/queue/close-trained', { method: 'POST', body: JSON.stringify({ taskId }) });

export const removeFromQueue = (taskId: number, reason: string) =>
  call<{ ok: true; warning: string | null }>('/api/tasker/trainings/queue/remove', { method: 'POST', body: JSON.stringify({ taskId, reason }) });

export const CLOSURES_KEY = ['tasker-training-closures'] as const;

export const fetchClosures = (from: string, to: string) =>
  call<TrainingClosuresResponse>(`/api/tasker/trainings/closures?from=${from}&to=${to}`);

export const createClosure = (input: TrainingClosureInput) =>
  call<{ closure: TrainingClosure }>('/api/tasker/trainings/closures', { method: 'POST', body: JSON.stringify(input) });

export const updateClosure = (id: number, input: TrainingClosureInput) =>
  call<{ closure: TrainingClosure }>(`/api/tasker/trainings/closures/${id}`, { method: 'PATCH', body: JSON.stringify(input) });

export const deleteClosure = (id: number) =>
  call<{ ok: true }>(`/api/tasker/trainings/closures/${id}`, { method: 'DELETE' });

/** «Проведено» (317): задачи «был» закрываются, неотмеченные → «не был» (задача снова в очереди тренера). */
export interface TrainingHeldResponse extends TrainingEventResponse { closed: number; missed: number; skipped: number; failed: { taskId: number; error: string }[] }
export const markTrainingHeld = (id: number) =>
  call<TrainingHeldResponse>(`/api/tasker/trainings/${id}/held`, { method: 'POST' });

/** «Объединить»: занятие sourceId (тот же тренер) сливается в id — записи и задачи переезжают, исходное отменяется. */
export const mergeTraining = (id: number, sourceId: number) =>
  call<TrainingEventResponse & { moved: number }>(`/api/tasker/trainings/${id}/merge`, { method: 'POST', body: JSON.stringify({ sourceId }) });

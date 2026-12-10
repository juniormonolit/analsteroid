'use client';
// Клиент API канбана запросов логистам v2 — задачи Битрикса (контракт engine/tasks/contract.ts, роуты /api/logist-kanban/v2/*).
// Ошибки — LogistV2Error с кодом движка: no_token (нет входа через Битрикс — ответ-результат не пишется вебхуком),
// unsure (Битрикс не ответил — действие могло пройти), forbidden, not_found, invalid, bitrix.
import { useQueryClient } from '@tanstack/react-query';
import type { LogistActionResponse, LogistApiError, LogistErrorCode, LogistTaskAction } from '../../engine/tasks/contract';

export const V2 = '/api/logist-kanban/v2';
export const UPLOAD_URL = `${V2}/upload`;

/** Ключи кэша: всё, что показывает задачи-запросы, начинается с 'logist-v2' — одно действие обновляет доску, ЛК и сделку. */
export const LOGIST_V2_KEY = 'logist-v2';
export const qk = {
  board: (qs: string) => [LOGIST_V2_KEY, 'board', qs] as const,
  my: () => [LOGIST_V2_KEY, 'my'] as const,
  deal: (dealId: number) => [LOGIST_V2_KEY, 'deal', dealId] as const,
  task: (id: number) => [LOGIST_V2_KEY, 'task', id] as const,
  suppliers: (id: number) => [LOGIST_V2_KEY, 'suppliers', id] as const,
};

export class LogistV2Error extends Error {
  constructor(public status: number, message: string, public code?: LogistErrorCode) { super(message); }
}

export async function v2Fetch<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init).catch(() => null);
  if (!r) throw new LogistV2Error(0, 'Нет связи с сервером — проверьте интернет и повторите');
  const j = (await r.json().catch(() => ({}))) as Partial<LogistApiError> & T;
  if (!r.ok) {
    const msg = r.status === 401 ? 'Сессия истекла — обновите страницу и войдите снова' : j.error || `Ошибка ${r.status}`;
    throw new LogistV2Error(r.status, msg, j.code);
  }
  return j;
}

export const postTaskAction = (taskId: number, action: LogistTaskAction) =>
  v2Fetch<LogistActionResponse>(`${V2}/task/${taskId}/action`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action),
  });

/** После действия: перечитать всё, где видны задачи-запросы (доска, ЛК, вкладка сделки, открытая карточка). */
export function useRefreshLogist() {
  const qc = useQueryClient();
  return () => { void qc.invalidateQueries({ queryKey: [LOGIST_V2_KEY] }); };
}

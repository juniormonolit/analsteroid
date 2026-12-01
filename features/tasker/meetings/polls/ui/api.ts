'use client';
// Опросы собраний — клиентские вызовы (app/api/tasker/meeting-polls/*, app/api/tasker/meetings/:id/polls).
import { useQuery } from '@tanstack/react-query';
import type { MeetingPollsResponse, PollTemplateInput, PollTemplatesResponse } from '../types';

export const POLL_TEMPLATES_KEY = ['tasker', 'poll-templates'] as const;

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error ?? `Ошибка ${r.status}`);
  return j as T;
}
const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export function usePollTemplates() {
  return useQuery<PollTemplatesResponse, Error>({
    queryKey: POLL_TEMPLATES_KEY, queryFn: () => call('/api/tasker/meeting-polls/templates'), staleTime: 30_000, retry: false,
  });
}
export const createPollTemplate = (t: PollTemplateInput) => call<{ id: number }>('/api/tasker/meeting-polls/templates', json('POST', t));
export const updatePollTemplate = (id: number, t: Partial<PollTemplateInput>) => call<{ ok: true }>(`/api/tasker/meeting-polls/templates/${id}`, json('PATCH', t));

/** Опросы собрания — только тем, кому сервер отдаёт (админы+, директор); 403 → null без ошибки. */
export function useMeetingPolls(meetingId: number | null, enabled: boolean) {
  return useQuery<MeetingPollsResponse | null, Error>({
    queryKey: ['tasker-meetings', 'polls', meetingId],
    enabled: enabled && !!meetingId,
    staleTime: 30_000,
    retry: false,
    queryFn: async () => {
      const r = await fetch(`/api/tasker/meetings/${meetingId}/polls`);
      if (r.status === 403) return null;
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((j as { error?: string }).error ?? `Ошибка ${r.status}`);
      return j as MeetingPollsResponse;
    },
  });
}

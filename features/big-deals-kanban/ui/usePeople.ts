'use client';
// Все активные сотрудники (GET /api/big-deals-kanban/people, engine/people.ts) — наблюдатели и @ в чате карточки.
import { useQuery } from '@tanstack/react-query';
import type { BigPersonOption } from '../engine/people';

export function useBigPeople(enabled = true) {
  return useQuery<BigPersonOption[]>({
    queryKey: ['big-deals-people'],
    enabled,
    queryFn: async () => {
      const r = await fetch('/api/big-deals-kanban/people');
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return (j.people ?? []) as BigPersonOption[];
    },
    staleTime: 10 * 60_000,
  });
}

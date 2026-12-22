'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isDealColumnOrder } from '@/lib/reports/dealColumnOrder';

const QK = ['me', 'ui-prefs', 'dealColumnsOrder'] as const;

/** Личный порядок колонок списка сделок — на аккаунте (users.ui_prefs.dealColumnsOrder), один для всех отчётов.
 *  enabled=false — анонимные страницы (/today): без запроса и без перестановки. */
export function useDealColumnOrder(enabled = true) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: QK,
    queryFn: async (): Promise<string[] | null> => {
      const r = await fetch('/api/me/ui-prefs', { cache: 'no-store' });
      if (!r.ok) throw new Error(String(r.status));
      const v = ((await r.json()) as { prefs?: { dealColumnsOrder?: unknown } }).prefs?.dealColumnsOrder;
      return isDealColumnOrder(v) && v.length ? v : null;
    },
    enabled, staleTime: 5 * 60_000, retry: 1,
  });
  const m = useMutation({
    mutationFn: async (next: string[] | null) => {
      const r = await fetch('/api/me/ui-prefs', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dealColumnsOrder: next }) });
      if (!r.ok) throw new Error(String(r.status));
    },
    // Оптимистично: колонка встаёт сразу, при ошибке — откат.
    onMutate: async next => {
      await qc.cancelQueries({ queryKey: QK });
      const prev = qc.getQueryData<string[] | null>(QK) ?? null;
      qc.setQueryData(QK, next);
      return { prev };
    },
    onError: (_e, _v, ctx) => { qc.setQueryData(QK, ctx?.prev ?? null); },
  });
  return { saved: enabled ? q.data ?? null : null, ready: enabled && q.isSuccess, save: (next: string[] | null) => m.mutate(next), failed: m.isError };
}

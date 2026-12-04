'use client';
// Клиент шаблонов ответов логистов: /api/logist-kanban/templates (engine/templates/types.ts — контракт).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LogistTemplate, TemplateInput, TemplateKind, TemplateScope, TemplatesListResponse } from '@/features/logist-kanban/engine/templates/types';

const BASE = '/api/logist-kanban/templates';
export const TEMPLATES_KEY = ['logist-templates'] as const;

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init ? { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } } : undefined);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error ?? `Ошибка ${r.status}`);
  return j as T;
}

export interface TemplatesQuery {
  manage?: boolean;
  /** Проект задачи (group_id): общие шаблоны других проектов не предлагаются. */
  groupId?: number | null;
  kind?: TemplateKind;
}

export function useLogistTemplates(q: TemplatesQuery = {}) {
  const sp = new URLSearchParams();
  if (q.manage) sp.set('manage', '1');
  if (q.groupId) sp.set('groupId', String(q.groupId));
  if (q.kind) sp.set('kind', q.kind);
  const qs = sp.toString();
  return useQuery<TemplatesListResponse>({
    queryKey: [...TEMPLATES_KEY, qs],
    queryFn: () => call<TemplatesListResponse>(qs ? `${BASE}?${qs}` : BASE),
    staleTime: 60_000,
  });
}

export function useTemplateMutations() {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: TEMPLATES_KEY });
  const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });
  return {
    create: useMutation({
      mutationFn: (input: TemplateInput) => call<{ template: LogistTemplate }>(BASE, json('POST', input)),
      onSuccess: done,
    }),
    update: useMutation({
      mutationFn: ({ id, patch }: { id: number; patch: Partial<Omit<TemplateInput, 'scope'>> }) =>
        call<{ template: LogistTemplate }>(`${BASE}/${id}`, json('PATCH', patch)),
      onSuccess: done,
    }),
    remove: useMutation({
      mutationFn: (id: number) => call<{ ok: true }>(`${BASE}/${id}`, { method: 'DELETE' }),
      onSuccess: done,
    }),
    reorder: useMutation({
      mutationFn: (o: { scope: TemplateScope; ids: number[] }) => call<{ ok: true }>(`${BASE}/order`, json('PUT', o)),
      onSettled: done,
    }),
  };
}

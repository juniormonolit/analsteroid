'use client';
// Данные общей библиотеки шаблонов (GET/POST/DELETE /api/templates; движок — features/templates/engine). Один кэш на
// всё приложение: пикер в любом окне и редактор в ЛК видят одно и то же. Мок (?mock=1 у превью) — без сервера.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DEFAULT_TEMPLATES } from '@/features/big-deals-kanban/engine/templateDefaults';
import { baseTagByName, type LibraryResponse, type LibTemplate, type TemplateCtx } from '@/features/templates/engine/library';

export const TEMPLATE_LIBRARY_KEY = ['template-library'];

/** Мок для превью: стартовый набор больших с тегами + пара текстовых шаблонов и личный тег. */
export function mockLibrary(): LibraryResponse {
  const tags = [
    { id: 1, name: 'ЧЛ', kind: 'base' as const, systemKey: 'chl' as const, canEdit: false },
    { id: 2, name: 'ЮЛ', kind: 'base' as const, systemKey: 'ul' as const, canEdit: false },
    { id: 3, name: 'Газобетон', kind: 'common' as const, systemKey: null, canEdit: true },
    { id: 4, name: 'Мои быстрые', kind: 'own' as const, systemKey: null, canEdit: true },
  ];
  const big: LibTemplate[] = DEFAULT_TEMPLATES.map((t, i) => {
    const base = baseTagByName(t.name);
    return {
      id: 100 + i, name: t.name, body: t.questions.join('\n'), kind: 'questions', isPublic: true, owner: 'РОП Осипов', mine: false, system: true, canEdit: true, sort: 100 + i,
      tagIds: base === 'chl' ? [1] : base === 'ul' ? [2] : [], myTagIds: [],
    };
  });
  const own: LibTemplate[] = [
    { id: 1, name: 'Перезвони сегодня', body: '{{Имя менеджера}}, перезвони клиенту сегодня и напиши итог в чат.', kind: 'text', isPublic: false, owner: 'вы', mine: true, system: false, canEdit: true, sort: 10, tagIds: [4], myTagIds: [] },
    { id: 2, name: 'Объект газобетон', body: 'Уточни адрес объекта и объём газобетона — нужна объектная цена.', kind: 'text', isPublic: true, owner: 'вы', mine: true, system: false, canEdit: true, sort: 20, tagIds: [3, 1], myTagIds: [] },
  ];
  return { templates: [...own, ...big], tags, canModerate: true };
}

export function useTemplateLibrary(mock = false) {
  return useQuery<LibraryResponse>({
    queryKey: [...TEMPLATE_LIBRARY_KEY, mock],
    queryFn: async () => {
      if (mock) return mockLibrary();
      const r = await fetch('/api/templates');
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return j as LibraryResponse;
    },
    staleTime: 5 * 60_000,
  });
}

/** Текст шаблона с подстановками для места вставки (заказчик — только видимый смотрящему, решает сервер). */
export async function renderTemplateText(text: string, ctx: TemplateCtx | null | undefined, mock = false): Promise<string> {
  if (!/\{\{/.test(text)) return text;
  if (mock) return text.replace(/\{\{\s*Имя менеджера\s*\}\}|\{\{\s*manager_first_name\s*\}\}/g, 'Иван').replace(/\{\{[^}]+\}\}/g, '…');
  const r = await fetch('/api/templates', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ op: 'render', body: text, clientKey: ctx?.clientKey ?? undefined, managerId: ctx?.managerId ?? undefined }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
  return j.text as string;
}

/** Запрос на изменение + обновление кэша библиотеки. */
export function useTemplateMutation(mock = false) {
  const qc = useQueryClient();
  return async (init: { method: 'POST' | 'DELETE'; body?: Record<string, unknown>; query?: string }, mockApply?: (d: LibraryResponse) => LibraryResponse): Promise<{ id?: number }> => {
    if (mock) {
      if (mockApply) qc.setQueryData<LibraryResponse>([...TEMPLATE_LIBRARY_KEY, true], d => (d ? mockApply(d) : d));
      return {};
    }
    const r = await fetch(`/api/templates${init.query ? `?${init.query}` : ''}`, {
      method: init.method, headers: init.body ? { 'Content-Type': 'application/json' } : undefined, body: init.body ? JSON.stringify(init.body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
    await qc.invalidateQueries({ queryKey: TEMPLATE_LIBRARY_KEY });
    return j;
  };
}

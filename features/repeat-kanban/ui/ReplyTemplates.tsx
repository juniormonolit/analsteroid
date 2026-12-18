'use client';
// Шаблоны ответа в окнах повторки. С 18.12 — общая библиотека «Мои шаблоны» с тегами (components/templates,
// миграция 335): те же шаблоны, что у больших, Задачника и логистов; таблица прежняя (kanban_reply_templates).
// Здесь — обёртки с контекстом повторки: заказчик (k → тег ЮЛ, c → ЧЛ) и менеджер для подстановок.
import { TemplatesButton, TemplatesPanel } from '@/components/templates/TemplatesPicker';
import { renderTemplateText, useTemplateLibrary } from '@/components/templates/useTemplateLibrary';
import type { LibTemplate } from '@/features/templates/engine/library';

export interface TemplateCtx { clientKey: string; managerId: string }

export const useReplyTemplates = () => useTemplateLibrary();

/** Готовый текст публичного шаблона по названию — для «Вернуть: звони, спрашивай» (п. 5). */
export async function renderTemplateByName(name: string, fallback: string, ctx: TemplateCtx, list?: LibTemplate[]): Promise<string> {
  const t = list?.find(x => x.name === name && (x.system || x.isPublic));
  const body = t?.body ?? fallback;
  try { return await renderTemplateText(body, ctx); } catch { return body.replace(/\{\{[^}]+\}\}\s*,?\s*/g, ''); }
}

/** Список шаблонов для поля чата (проп templates у ThreadComposer). */
export function ReplyTemplatesList({ ctx, onInsert, onClose }: { ctx: TemplateCtx; onInsert: (text: string) => void; onClose?: () => void }) {
  return <TemplatesPanel ctx={ctx} onInsert={onInsert} onClose={onClose} />;
}

/** Кнопка «Шаблоны ▾» у поля комментария. */
export function ReplyTemplateButton({ ctx, onInsert }: { ctx: Partial<TemplateCtx> | null; onInsert: (text: string) => void }) {
  return <TemplatesButton ctx={ctx} onInsert={onInsert} />;
}

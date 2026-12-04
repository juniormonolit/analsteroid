import { NextRequest, NextResponse } from 'next/server';
import { NO_STORE, jsonBody, withScope } from '@/features/logist-kanban/engine/templates/http';
import { renderTemplate } from '@/features/logist-kanban/engine/templates/render';
import { getVisibleTemplate } from '@/features/logist-kanban/engine/templates/repo';
import type { TemplateContext } from '@/features/logist-kanban/engine/templates/types';
import { TemplateError } from '@/features/logist-kanban/engine/templates/validate';

// POST { id, ctx: TemplateContext } → { text, missing, kind } — подстановка данных задачи/сделки в шаблон.
// Та же чистая функция renderTemplate доступна и на клиенте (TemplatePicker рендерит без запроса); этот роут —
// для серверных потребителей и бота, которым не нужен весь список.
export const dynamic = 'force-dynamic';

const KEYS = ['manager_name', 'deal_id', 'deal_url', 'product_group', 'volume', 'address', 'logist_name'] as const;

function cleanCtx(raw: unknown): TemplateContext {
  const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const out: TemplateContext = {};
  for (const k of KEYS) {
    const v = r[k];
    if (typeof v === 'string' || typeof v === 'number') (out as Record<string, string | number>)[k] = typeof v === 'string' ? v.slice(0, 500) : v;
  }
  return out;
}

export async function POST(req: NextRequest) {
  return withScope('render', async scope => {
    const b = await jsonBody(req) as { id?: unknown; ctx?: unknown };
    const id = Number(b?.id);
    if (!Number.isInteger(id) || id <= 0) throw new TemplateError('Некорректный id шаблона');
    const t = await getVisibleTemplate(scope, id);
    return NextResponse.json({ ...renderTemplate(t.body, cleanCtx(b.ctx)), kind: t.kind }, { headers: NO_STORE });
  });
}

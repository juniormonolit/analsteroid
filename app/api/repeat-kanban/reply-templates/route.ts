import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { hasPerm } from '@/lib/auth/perms';
import { canSessionSeeClientRef } from '@/lib/auth/modulesAccess';
import { canModerate, deleteReplyTemplate, listReplyTemplates, ReplyTemplateError, saveReplyTemplate } from '@/features/repeat-kanban/engine/replyTemplates';
import { CLIENT_KEY_RE, MANAGER_ID_RE, renderPlaceholders, SettingsError } from '@/features/repeat-kanban/engine/settings';

// Шаблоны ответов РОПа в окне задачи канбана повторных (ТЗ 03.12, п. 4; engine/replyTemplates.ts).
//   GET                                   → { templates, canModerate }
//   POST { render: true, body, clientKey, managerId } → { text }  — подстановки по заказчику карточки
//   POST { id?, name, body, isPublic }    → { id }                — создать / изменить
//   DELETE ?id=                           → { ok }
export const dynamic = 'force-dynamic';

async function guard() {
  const session = await getSession().catch(() => null);
  if (!session) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  if (!hasPerm(session, 'section.repeat_kanban')) return { error: NextResponse.json({ error: 'Нет доступа к канбану повторных' }, { status: 403 }) };
  return { session };
}

const fail = (e: unknown, where: string) => {
  if (e instanceof ReplyTemplateError) return NextResponse.json({ error: e.message }, { status: e.status });
  if (e instanceof SettingsError) return NextResponse.json({ error: e.message }, { status: 400 });
  console.error(`[repeat reply-templates ${where}]`, e instanceof Error ? e.message : e);
  return NextResponse.json({ error: 'Не удалось — попробуйте ещё раз' }, { status: 500 });
};

export async function GET() {
  const g = await guard();
  if ('error' in g) return g.error;
  try {
    return NextResponse.json({ templates: await listReplyTemplates(g.session), canModerate: canModerate(g.session) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) { return fail(e, 'GET'); }
}

export async function POST(req: NextRequest) {
  const g = await guard();
  if ('error' in g) return g.error;
  const b = await req.json().catch(() => ({})) as Record<string, unknown>;
  try {
    if (b.render === true) {
      const body = typeof b.body === 'string' ? b.body.slice(0, 3000) : '';
      const clientKey = typeof b.clientKey === 'string' ? b.clientKey.trim().toLowerCase() : '';
      const managerId = typeof b.managerId === 'string' ? b.managerId : '';
      if (!CLIENT_KEY_RE.test(clientKey) || !MANAGER_ID_RE.test(managerId)) return NextResponse.json({ error: 'Некорректный заказчик' }, { status: 400 });
      if (!(await canSessionSeeClientRef(g.session, clientKey.replace(/^x/, 'c')))) return NextResponse.json({ error: 'Этот заказчик вне вашей зоны' }, { status: 403 });
      return NextResponse.json({ text: await renderPlaceholders(body, { clientKey, managerId }) });
    }
    return NextResponse.json({ id: await saveReplyTemplate(g.session, b) });
  } catch (e) { return fail(e, 'POST'); }
}

export async function DELETE(req: NextRequest) {
  const g = await guard();
  if ('error' in g) return g.error;
  const id = Number(req.nextUrl.searchParams.get('id'));
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: 'Некорректный шаблон' }, { status: 400 });
  try { await deleteReplyTemplate(g.session, id); return NextResponse.json({ ok: true }); } catch (e) { return fail(e, 'DELETE'); }
}

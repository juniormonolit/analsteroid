// Общая библиотека шаблонов «Мои шаблоны» с тегами (план 18.12, миграция 335; features/templates/engine).
//   GET                                                   → LibraryResponse { templates, tags, canModerate }
//   POST { op: 'render', body, clientKey?, managerId? }   → { text } — подстановки (заказчик — только видимый смотрящему)
//   POST { op: 'save', id?, name, body, kind, isPublic, tagIds } → { id }
//   POST { op: 'myTags', templateId, tagIds }             → { ok } — личная раскладка чужого публичного шаблона
//   POST { op: 'tag', id?, name, common? }                → { id } — создать / переименовать тег
//   DELETE ?id=  (шаблон) | ?tag=  (тег)                  → { ok }
// Доступ — любой вошедший: шаблоны — его тексты; чужие видны только публичные.
import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { canSessionSeeClientRef } from '@/lib/auth/modulesAccess';
import { CLIENT_KEY_RE, MANAGER_ID_RE, renderPlaceholders, renderWithoutClient, SettingsError } from '@/features/repeat-kanban/engine/settings';
import { deleteTag, deleteTemplate, loadLibrary, saveTag, saveTemplate, setMyTemplateTags, TemplateLibError } from '@/features/templates/engine/repo';
import { BODY_MAX } from '@/features/templates/engine/library';

export const dynamic = 'force-dynamic';

const fail = (e: unknown, where: string) => {
  if (e instanceof TemplateLibError) return NextResponse.json({ error: e.message }, { status: e.status });
  if (e instanceof SettingsError) return NextResponse.json({ error: e.message }, { status: 400 });
  console.error(`[templates ${where}]`, e instanceof Error ? e.message : e);
  return NextResponse.json({ error: 'Не удалось — попробуйте ещё раз' }, { status: 500 });
};

export async function GET() {
  const session = await getSession().catch(() => null);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    return NextResponse.json(await loadLibrary(session), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) { return fail(e, 'GET'); }
}

export async function POST(req: NextRequest) {
  const session = await getSession().catch(() => null);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const b = await req.json().catch(() => ({})) as Record<string, unknown>;
  try {
    switch (b.op) {
      case 'render': {
        const body = typeof b.body === 'string' ? b.body.slice(0, BODY_MAX) : '';
        const clientKey = typeof b.clientKey === 'string' ? b.clientKey.trim().toLowerCase() : '';
        const managerId = typeof b.managerId === 'string' && MANAGER_ID_RE.test(b.managerId) ? b.managerId : null;
        if (clientKey && CLIENT_KEY_RE.test(clientKey) && await canSessionSeeClientRef(session, clientKey.replace(/^x/, 'c'))) {
          return NextResponse.json({ text: await renderPlaceholders(body, { clientKey, managerId: managerId ?? '0' }) });
        }
        return NextResponse.json({ text: await renderWithoutClient(body, managerId) });
      }
      case 'save': return NextResponse.json({ id: await saveTemplate(session, b) });
      case 'myTags': {
        const id = Number(b.templateId);
        if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: 'Некорректный шаблон' }, { status: 400 });
        await setMyTemplateTags(session, id, b.tagIds);
        return NextResponse.json({ ok: true });
      }
      case 'tag': return NextResponse.json({ id: await saveTag(session, b) });
      default: return NextResponse.json({ error: 'Неизвестное действие' }, { status: 400 });
    }
  } catch (e) { return fail(e, String(b.op)); }
}

export async function DELETE(req: NextRequest) {
  const session = await getSession().catch(() => null);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const id = Number(req.nextUrl.searchParams.get('id'));
  const tag = Number(req.nextUrl.searchParams.get('tag'));
  try {
    if (Number.isInteger(tag) && tag > 0) { await deleteTag(session, tag); return NextResponse.json({ ok: true }); }
    if (Number.isInteger(id) && id > 0) { await deleteTemplate(session, id); return NextResponse.json({ ok: true }); }
    return NextResponse.json({ error: 'Некорректный шаблон' }, { status: 400 });
  } catch (e) { return fail(e, 'DELETE'); }
}

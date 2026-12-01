import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { superadminError } from '@/lib/auth/perms';
import { analyticsDb } from '@/lib/db/clients';
import { loadRopCyclesSettings, saveRopCyclesSettings } from '@/features/rop-kanban/engine/staleSettings';

// Настройки рассылки «Висяков» (bot_channels.rop_cycles): вкл/выкл и режим предпросмотр/боевой. Только супер-админ.
// Получатели правятся в «Настройки → Боты → Аналитик» (общий реестр функций), здесь — только показываются.
export const dynamic = 'force-dynamic';

export async function GET() {
  const session = await getSession();
  const err = superadminError(session);
  if (err) return err;
  const s = await loadRopCyclesSettings();
  const ids = [...new Set([...s.recipients, s.previewTo])];
  const r = await analyticsDb().query<{ id: string; name: string | null }>(
    `SELECT DISTINCT ON (manager_bitrix_user_id::text) manager_bitrix_user_id::text AS id, manager_name AS name
       FROM sa.org_resolved_hierarchy WHERE manager_bitrix_user_id::text = ANY($1)`, [ids],
  ).catch(() => ({ rows: [] as { id: string; name: string | null }[] }));
  const names = Object.fromEntries(r.rows.map(x => [x.id, x.name ?? `#${x.id}`]));
  return NextResponse.json({ ...s, names });
}

export async function PATCH(req: Request) {
  const session = await getSession();
  const err = superadminError(session);
  if (err) return err;
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Некорректный JSON' }, { status: 400 }); }
  const input: { enabled?: boolean; mode?: 'preview' | 'live' } = {};
  if (typeof body.enabled === 'boolean') input.enabled = body.enabled;
  if (body.mode === 'preview' || body.mode === 'live') input.mode = body.mode;
  if (!Object.keys(input).length) return NextResponse.json({ error: 'Нечего менять' }, { status: 400 });
  try {
    return NextResponse.json(await saveRopCyclesSettings(input, session!.login));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Не удалось сохранить' }, { status: 409 });
  }
}

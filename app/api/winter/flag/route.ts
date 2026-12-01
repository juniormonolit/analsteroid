import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { hasPerm } from '@/lib/auth/perms';
import { readWinterFlag, writeWinterFlag } from '@/features/winter/flagStore';

// Флаг зимнего оформления для всех пользователей («Настройки → Зима — песочница»).
// Решение владельца 01.12: управлять могут админы и выше (section.settings или
// супер-админ), а не только супер-админ, как общий /api/settings/feature-flags.

function canManage(session: Awaited<ReturnType<typeof getSession>>): boolean {
  return !!session && (session.isSuperadmin || hasPerm(session, 'section.settings'));
}

export async function GET() {
  const session = await getSession();
  if (!canManage(session)) return NextResponse.json({ error: 'Нет доступа' }, { status: 403 });
  return NextResponse.json({ value: await readWinterFlag() });
}

export async function PUT(req: NextRequest) {
  const session = await getSession();
  if (!canManage(session)) return NextResponse.json({ error: 'Нет доступа' }, { status: 403 });
  const body = await req.json().catch(() => null) as { value?: unknown } | null;
  const v = body?.value;
  if (v !== true && v !== false && v !== null) {
    return NextResponse.json({ error: 'value: true | false | null' }, { status: 400 });
  }
  await writeWinterFlag(v, session!.login);
  return NextResponse.json({ ok: true, value: v });
}

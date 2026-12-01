import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { systemDb } from '@/lib/db/clients';
import { DEFAULT_THEME, isTheme, normalizeTheme } from '@/lib/theme';

// Тема оформления (ЛК, рядом с «Масштаб таблиц») — серверное состояние per-user
// (users.theme, migration 070, расширено до 3 значений migration 145 — задача 2999
// «Монолитика Glass», до 4 значений migration 148 — 'classic', вид до редизайна,
// он же дефолт по решению владельца 04.08), тот же паттерн, что /api/me/table-scale.
//
// НАМЕРЕННО не в lib/auth/session.ts (см. комментарий в table-scale/route.ts и в
// самой миграции 070) — getSession() на пути КАЖДОГО запроса, отдельный SELECT здесь
// падает только на этом эндпоинте, если колонки ещё нет (до наката миграции Артёмом).
// С 01.12 тем две — 'light' и 'dark' (lib/theme.ts). GET отдаёт только их: старые
// значения (classic/mono/kulikov), которые лежат в БД до миграции 308, молча
// переводятся normalizeTheme(). PATCH принимает только новые; оба значения
// разрешены и старым CHECK (миграция 224), и новым (308).

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const res = await systemDb().query<{ theme: string }>(
    `SELECT theme FROM users WHERE id = $1`,
    [session.id]
  );
  return NextResponse.json({ theme: res.rows[0] ? normalizeTheme(res.rows[0].theme) : DEFAULT_THEME });
}

export async function PATCH(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const theme = String(body.theme ?? '');
  if (!isTheme(theme)) {
    return NextResponse.json({ error: 'theme must be light or dark' }, { status: 400 });
  }

  await systemDb().query(`UPDATE users SET theme = $1 WHERE id = $2`, [theme, session.id]);
  return NextResponse.json({ theme });
}

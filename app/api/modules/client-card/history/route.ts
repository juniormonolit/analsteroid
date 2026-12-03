import { NextRequest, NextResponse } from 'next/server';
import { moduleActor, readWidgetGrant, WIDGET_TOKEN_HEADER } from '@/lib/bitrix/widgetGrant';
import { getSession, loadSessionUserById, type SessionUser } from '@/lib/auth/session';
import { parseClientRef } from '@/features/client-module/engine/clientModule';
import { fetchClientHistory } from '@/features/client-module/engine/history';

// Единая «Карточка клиента» (20.10): путь покупок, лента звонков, кто вёл. Тот же
// доступ, что у основной ручки модуля: сессия с видимостью клиента или пропуск вкладки
// Битрикса на этого клиента (lib/bitrix/widgetGrant.ts).
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const ref = parseClientRef(sp.get('contactId'), sp.get('companyId'));
  if (!ref) return NextResponse.json({ error: 'Укажите ID контакта или компании' }, { status: 400 });
  if (!(await moduleActor(req, ref))) return NextResponse.json({ error: 'Нет доступа — откройте карточку клиента заново' }, { status: 403 });
  try {
    const history = await fetchClientHistory(ref);
    // Номер заказчика в «Звонках» — только «директор и выше» (решение владельца 03.12):
    // режем на сервере, чтобы номер не уходил в браузер остальным.
    if (!canSeeClientPhone(await viewer(req))) for (const c of history.calls) c.phone = null;
    return NextResponse.json(history);
  } catch (e) {
    console.error('[modules/client-card/history]', e);
    return NextResponse.json({ error: 'Не удалось загрузить историю клиента' }, { status: 500 });
  }
}

/** «Директор и выше»: супер-админ, роль «Администратор» или «Директор» (как canViewBigBrother). */
function canSeeClientPhone(s: SessionUser | null): boolean {
  return !!s && (s.isSuperadmin || s.roleName === 'Администратор' || s.roleName === 'Директор');
}

/** Кто смотрит: сессия Монолитики или владелец пропуска виджета Битрикса. */
async function viewer(req: NextRequest): Promise<SessionUser | null> {
  const session = await getSession().catch(() => null);
  if (session) return session;
  const grant = await readWidgetGrant(req.headers.get(WIDGET_TOKEN_HEADER));
  return grant ? loadSessionUserById(grant.userId).catch(() => null) : null;
}

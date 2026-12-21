import { NextRequest, NextResponse } from 'next/server';
import { isViewAllRole } from '@/lib/auth/readOnly';
import { moduleActor, readWidgetGrant, WIDGET_TOKEN_HEADER } from '@/lib/bitrix/widgetGrant';
import { getSession, type SessionUser } from '@/lib/auth/session';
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
    // Номер заказчика в «Звонках» (решения владельца 03.12): во вкладке Битрикса — всем
    // (номер и так в карточке CRM), в самой Монолитике — только «директор и выше».
    // Режем на сервере, чтобы номер не уходил в браузер остальным.
    if (!(await fromBitrixCard(req, ref)) && !canSeeClientPhone(await getSession().catch(() => null))) {
      for (const c of history.calls) c.phone = null;
    }
    return NextResponse.json(history);
  } catch (e) {
    console.error('[modules/client-card/history]', e);
    return NextResponse.json({ error: 'Не удалось загрузить историю клиента' }, { status: 500 });
  }
}

/** «Директор и выше»: супер-админ, роль «Администратор» или «Директор» (как canViewBigBrother). */
function canSeeClientPhone(s: SessionUser | null): boolean {
  return !!s && (s.isSuperadmin || s.roleName === 'Администратор' || s.roleName === 'Директор' || isViewAllRole(s));
}

/** Запрос из вкладки «Карточка клиента» в Битриксе: действующий пропуск виджета на этого клиента. */
async function fromBitrixCard(req: NextRequest, ref: string): Promise<boolean> {
  const grant = await readWidgetGrant(req.headers.get(WIDGET_TOKEN_HEADER));
  return !!grant && grant.ref === ref;
}

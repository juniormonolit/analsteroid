import { NextRequest, NextResponse, after } from 'next/server';
import { authenticateBitrixEvent } from '@/lib/bitrix/eventsAuth';
import { crmEventFromBody } from '@/features/phone-stoplist/rules';

// Приёмник исходящего вебхука Битрикса по карточкам CRM: ONCRMCONTACTADD / ONCRMCONTACTUPDATE / ONCRMCOMPANYADD /
// ONCRMCOMPANYUPDATE (стоп-лист номеров, features/phone-stoplist). Битрикс присылает только ID — отвечаем сразу,
// карточку дочитываем после ответа. Сессии нет: доступ по application_token исходящего вебхука, fail-closed
// (как task-events): домен = BITRIX_PORTAL_DOMAIN, токен = BITRIX_CRM_EVENTS_APP_TOKEN (свой у этого вебхука).
// Не задан — отказ всем; страховкой работает опрос раз в 15 минут (phoneStoplist). В лог — только событие и ID.
export const dynamic = 'force-dynamic';

let notConfiguredWarned = false;

export async function POST(req: NextRequest) {
  const contentType = req.headers.get('content-type') || '';
  const data: Record<string, unknown> = {};
  if (contentType.includes('application/json')) {
    Object.assign(data, await req.json().catch(() => ({})));
  } else {
    const form = await req.formData().catch(() => null);
    if (form) for (const [key, value] of form.entries()) data[key] = String(value);
  }

  const auth = authenticateBitrixEvent(data, {
    BITRIX_PORTAL_DOMAIN: process.env.BITRIX_PORTAL_DOMAIN,
    BITRIX_EVENTS_APP_TOKEN: process.env.BITRIX_CRM_EVENTS_APP_TOKEN,
  });
  if (!auth.ok) {
    if (auth.reason === 'token_not_configured') {
      if (!notConfiguredWarned) {
        notConfiguredWarned = true;
        console.error('[bitrix/crm-events] BITRIX_CRM_EVENTS_APP_TOKEN не задан — все события отклоняются (fail-closed). '
          + `Задайте его в secrets.env = «Токен приложения» исходящего вебхука (получен ${auth.hint}).`);
      }
    } else {
      console.warn(`[bitrix/crm-events] отклонено: ${auth.reason === 'domain' ? 'чужой домен' : `токен не совпал (${auth.hint})`}`);
    }
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  const ev = crmEventFromBody(data);
  if (!ev) return NextResponse.json({ ok: true, skipped: true });
  after(async () => {
    try {
      const { checkFromEvent } = await import('@/features/phone-stoplist/engine');
      await checkFromEvent(ev.entity, ev.id, ev.add);
    } catch (e) {
      const code = (e as { code?: string }).code ?? '';
      if (code !== '42P01') console.warn(`[bitrix/crm-events] ${ev.event} ${ev.id}: проверка не удалась —`, e instanceof Error ? e.message : e);
    }
  });
  return NextResponse.json({ ok: true });
}

import { NextRequest, NextResponse, after } from 'next/server';
import { authenticateBitrixEvent } from '@/lib/bitrix/eventsAuth';
import { enqueueTaskEvent, taskEventFromBody } from '@/features/logist-kanban/engine/events/ingest';
import { enqueueMyTaskEvent } from '@/features/my-tasks/engine/events';

// Приёмник исходящего вебхука Битрикса по задачам (канбан логистов v2): ONTASKADD / ONTASKUPDATE / ONTASKCOMMENTADD.
// Битрикс присылает только ID задачи и без повторов — отвечаем сразу, задачу дочитываем в фоне
// (features/logist-kanban/engine/events/ingest.ts). Сессии нет: доступ по application_token исходящего вебхука,
// fail-closed (как lib/bitrix/eventsAuth.ts): домен = BITRIX_PORTAL_DOMAIN, токен = BITRIX_TASK_EVENTS_APP_TOKEN
// (свой у этого вебхука, не путать с BITRIX_EVENTS_APP_TOKEN бота «Аналитик»). Не задан — отказ всем.
// В лог — только событие и ID задачи; тело (и токен) не пишутся.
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
    BITRIX_EVENTS_APP_TOKEN: process.env.BITRIX_TASK_EVENTS_APP_TOKEN,
  });
  if (!auth.ok) {
    if (auth.reason === 'token_not_configured') {
      if (!notConfiguredWarned) {
        notConfiguredWarned = true;
        console.error('[bitrix/task-events] BITRIX_TASK_EVENTS_APP_TOKEN не задан — все события отклоняются (fail-closed). '
          + `Задайте его в secrets.env = «Токен приложения» исходящего вебхука (получен ${auth.hint}).`);
      }
    } else {
      console.warn(`[bitrix/task-events] отклонено: ${auth.reason === 'domain' ? 'чужой домен' : `токен не совпал (${auth.hint})`}`);
    }
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  const ev = taskEventFromBody(data);
  if (!ev) return NextResponse.json({ ok: true, skipped: true });
  // Второй потребитель — «Мои задачи» (my_tasks_bx): своя очередь в памяти, ошибки ловит сама, логистов не задевает.
  // Получает и ONTASKDELETE (пометка удалённой), остальное — как раньше только для логистов.
  after(() => { try { enqueueMyTaskEvent(ev.taskId, ev.event); } catch { /* не мешать логистам */ } });
  if (ev.event === 'ONTASKDELETE') return NextResponse.json({ ok: true });
  // Ответ Битриксу — сразу; дочитка задачи, журнал и сброс снимка — после ответа.
  after(() => enqueueTaskEvent(ev.taskId, ev.event));
  return NextResponse.json({ ok: true });
}

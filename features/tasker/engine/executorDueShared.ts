// Чистая часть напоминания «Сегодня срок» (executorNotify.ts), без БД — её проверяет scripts/assert-tasker-executor-due.ts.

export interface DueRow {
  manager_name: string | null; manager_bitrix_id: string;
  attended_event: string | null; event_title: string | null; event_start: Date | null;
}

/** Задачи отмеченных «был» — по занятиям: осталось нажать «Проведено» (чистая функция — текст для бота). */
export function heldMessage(events: { id: string; title: string; date: string; who: string[] }[], baseUrl: string): string {
  return [`[B]Занятие прошло — осталось нажать «Проведено»[/B]. Вы отметили, кто был, но задачи ещё открыты, а срок у них сегодня:`,
    ...events.map(e => `• [URL=${baseUrl}/tasker/trainings?event=${e.id}]«${e.title}», ${e.date}[/URL] — ${e.who.join(', ')}`),
    'Откройте занятие и нажмите «Проведено» — задачи всех отмеченных закроются сами.'].join('\n');
}

/** Делит задачи со сроком сегодня: обычные и те, чей менеджер уже отмечен «был» (последние — по занятиям). */
export function splitDue<T extends DueRow>(list: T[]) {
  const open = list.filter(r => !r.attended_event);
  const byEvent = new Map<string, { id: string; title: string; date: string; who: string[] }>();
  for (const r of list) {
    if (!r.attended_event) continue;
    const e = byEvent.get(r.attended_event) ?? { id: r.attended_event, title: r.event_title ?? 'Обучение', who: [] as string[],
      date: r.event_start ? new Date(r.event_start.getTime() + 3 * 3600_000).toISOString().slice(5, 10).split('-').reverse().join('.') : '' };
    e.who.push(r.manager_name ?? `#${r.manager_bitrix_id}`);
    byEvent.set(r.attended_event, e);
  }
  return { open, held: list.filter(r => r.attended_event), events: [...byEvent.values()] };
}

// Откуда взялась задача повторки (собрание 14.12: «разнеси ручками и не ручками» — РОПы не понимают, что из продаж
// «эффективности» поставлено руками из канбана, а что создано автоматом). Чистые функции — сервер (results.ts),
// окно аналитики и проверка scripts/assert-repeat-task-origin.ts.
//
// Источник — журнал канбана (repeat_kanban_events, событие постановки с task_id) и копия Битрикса:
//   • kanban — РОП нажал в канбане («Сделка + задача», «+ Задача», возврат из отказа, замена задачи);
//   • queue  — РОП поставил в очередь, выдана по месту (payload.via = 'queue') — тоже решение человека;
//   • auto   — автопостановка Монолитики по минимуму задач (payload.via = 'auto' / actor_type = 'system');
//   • robot  — в журнале нет, в Битриксе пачкой: ≥ ROBOT_MIN задач одного постановщика с разрывом ≤ ROBOT_GAP_MS
//              (то же правило, что «День РОПа», big-brother/engine/rop/robot.ts: руками быстрее ~20 с не поставить);
//   • bitrix — в журнале нет и не пачка: поставлена прямо в Битриксе человеком (или одиночным роботом — его не отличить;
//              и всё, что до журнала канбана, 20.10).
// «Вручную» = kanban + queue + bitrix; «автоматически» = auto + robot.

export type TaskOrigin = 'kanban' | 'queue' | 'auto' | 'robot' | 'bitrix';
export const ORIGIN_LABEL: Record<TaskOrigin, string> = {
  kanban: 'из канбана',
  queue: 'из очереди РОПа',
  auto: 'автопостановка',
  robot: 'робот Битрикса',
  bitrix: 'в Битриксе вручную',
};
export const isAutoOrigin = (o: TaskOrigin | null | undefined) => o === 'auto' || o === 'robot';

/** События журнала, которыми канбан ставит задачу (как REPEAT_CREATE_EVENTS «Дня РОПа»). */
export const CREATE_EVENTS = ['deal_task_created', 'deal_returned_from_reject', 'task_created', 'task_replaced'] as const;
export const ROBOT_GAP_MS = 20_000;
export const ROBOT_MIN = 3;

/** Строка журнала → источник: via из payload, системный актор — автопостановка. */
export function journalOrigin(via: unknown, actorType: unknown): 'kanban' | 'queue' | 'auto' {
  if (via === 'auto' || actorType === 'system') return 'auto';
  if (via === 'queue') return 'queue';
  return 'kanban';
}

/**
 * Источник каждой задачи. journal — задачи, известные журналу канбана (с их источником); остальные — по пачкам постановщика.
 */
export function classifyOrigins(
  tasks: { id: number; createdBy: string | null; createdAt: number }[],
  journal: Map<number, 'kanban' | 'queue' | 'auto'>,
): Map<number, TaskOrigin> {
  const out = new Map<number, TaskOrigin>();
  const byCreator = new Map<string, { id: number; at: number }[]>();
  for (const t of tasks) {
    const j = journal.get(t.id);
    if (j) { out.set(t.id, j); continue; }
    out.set(t.id, 'bitrix');
    if (!t.createdBy) continue;
    const l = byCreator.get(t.createdBy) ?? [];
    l.push({ id: t.id, at: t.createdAt });
    byCreator.set(t.createdBy, l);
  }
  for (const list of byCreator.values()) {
    list.sort((a, b) => a.at - b.at || a.id - b.id);
    let run: { id: number; at: number }[] = [];
    const flush = () => { if (run.length >= ROBOT_MIN) for (const x of run) out.set(x.id, 'robot'); run = []; };
    for (const x of list) {
      const prev = run[run.length - 1];
      if (prev && x.at - prev.at > ROBOT_GAP_MS) flush();
      run.push(x);
    }
    flush();
  }
  return out;
}

// Срок в формах ПП — одна строка «YYYY-MM-DDTHH:mm» по МСК (общий пикер components/task-window/DeadlineField, 08.12).
// До 08.12 форма решения хранила срок двумя полями — дата `deadline` «YYYY-MM-DD» + время `time` «HH:mm»
// (по умолчанию 19:00), и так же лежат старые черновики в localStorage (useStoredDraft, ТЗ 03.12 п. 10).
// API канбана (`task_return` / `task_reschedule` / `create_task`) по-прежнему принимает дату и время раздельно —
// серверные проверки (5 минут у переноса, срок в прошлом у возврата) не менялись, режем на клиенте.

const FIELD = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Время старых черновиков без своего времени — прежнее значение по умолчанию формы. */
export const LEGACY_DEFAULT_TIME = '19:00';

/** Срок из черновика любой версии: новая строка — как есть; старые {deadline: день, time} — склеиваем;
 *  мусор (битый черновик, чужой формат) — пусто, форма не падает. */
export function deadlineFromDraft(deadline: unknown, time?: unknown): string {
  if (typeof deadline !== 'string' || !deadline) return '';
  if (FIELD.test(deadline)) return deadline;
  if (DAY.test(deadline)) return `${deadline}T${typeof time === 'string' && TIME.test(time) ? time : LEGACY_DEFAULT_TIME}`;
  return '';
}

/** Строка поля → поля API ПП. Пусто — { deadline: null } (откат/смена менеджера: «не задан — через 5 дней»). */
export function splitDeadline(v: string): { deadline: string | null; deadlineTime?: string } {
  return FIELD.test(v) ? { deadline: v.slice(0, 10), deadlineTime: v.slice(11, 16) } : { deadline: null };
}

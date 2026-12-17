// «Задача РОПу» (отзыв руководителей 17.12): директор ставит задачу прямо РОПу — без менеджеров, длительности, пары
// «срок / замер», записи на обучение. Поток — как «Назначить» в БЧ: выбрал РОПа, написал, срок (дата + время), «Поставить».
// ЧИСТЫЕ функции, общие для формы (клиент) и движка (engine/ropTask.ts): разбор запроса, заголовок, описание.
// Тест — scripts/assert-tasker-rop-task.ts.

/** Маркер задач РОПу в tasker_tasks.marker: `TSK-rop-<ключ формы>` (ключ — защита от двойного нажатия). */
export const ROP_TASK_MARKER_PREFIX = 'TSK-rop';

/** POST /api/tasker/rop-task */
export interface RopTaskRequest {
  ropBitrixId: string;
  /** «Что сделать»: шаблон + своё, уже склеенные формой */
  body: string;
  templateId: number | null;
  /** показатель / товарная группа — по желанию; есть → в описание цифры отдела РОПа за период */
  metricId: string | null;
  period: { from: string; to: string } | null;
  /** «YYYY-MM-DDTHH:mm» по Москве (как пикер БЧ) или ISO */
  deadline: string;
  /** ключ открытия формы: повтор с тем же ключом не создаёт вторую задачу */
  clientKey: string;
}

export interface RopTaskResponse {
  taskerTaskId: number;
  bitrixTaskId: number | null;
  duplicate: boolean;
  ropName: string;
  /** Битрикс не принял сразу — текст (задача сохранена, повторим) */
  warning: string | null;
}

/** Кого можно выбрать исполнителем (GET /api/tasker/rop-task). */
export interface RopTaskOption {
  id: string;
  name: string;
  /** отдел(ы) */
  hint: string | null;
  role: 'rop' | 'director';
  /** РОП отдела, где постановщик — директор: в списке первыми */
  mine: boolean;
}
export interface RopTaskOptionsResponse {
  /** может ли нажавший ставить задачи РОПам (тот же признак, что «широкий постановщик»: админ / директор) */
  allowed: boolean;
  options: RopTaskOption[];
}

export class RopTaskInputError extends Error {}

const isYmd = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

export function parseRopTask(raw: unknown): RopTaskRequest {
  const b = (raw ?? {}) as Record<string, unknown>;
  const rop = String(b.ropBitrixId ?? '').trim();
  if (!/^\d+$/.test(rop)) throw new RopTaskInputError('Выберите РОПа');
  const body = typeof b.body === 'string' ? b.body.trim().slice(0, 20_000) : '';
  if (!body) throw new RopTaskInputError('Напишите, что сделать');
  const deadline = typeof b.deadline === 'string' ? b.deadline.trim() : '';
  if (!deadline || Number.isNaN(Date.parse(/T\d{2}:\d{2}$/.test(deadline) ? `${deadline}:00+03:00` : deadline))) {
    throw new RopTaskInputError('Укажите срок задачи');
  }
  const clientKey = typeof b.clientKey === 'string' ? b.clientKey.replace(/[^\w-]/g, '').slice(0, 40) : '';
  if (clientKey.length < 6) throw new RopTaskInputError('Нет ключа формы — обновите страницу');
  const metricId = typeof b.metricId === 'string' && b.metricId.trim() ? b.metricId.trim().slice(0, 80) : null;
  const p = b.period as { from?: unknown; to?: unknown } | null | undefined;
  const period = metricId && p && isYmd(p.from) && isYmd(p.to) && p.from <= p.to ? { from: p.from, to: p.to } : null;
  if (metricId && !period) throw new RopTaskInputError('Некорректный период цифр');
  const templateId = Number.isInteger(Number(b.templateId)) && Number(b.templateId) > 0 ? Number(b.templateId) : null;
  return { ropBitrixId: rop, body, templateId, metricId, period, deadline, clientKey };
}

/** «YYYY-MM-DDTHH:mm» (Москва) → ISO; ISO — как есть. */
export function ropDeadlineIso(v: string): string {
  return new Date(/T\d{2}:\d{2}$/.test(v) ? `${v}:00+03:00` : v).toISOString();
}

/** Заголовок: первая строка «что сделать» (без BB-кодов), коротко. */
export function ropTaskTitle(body: string, metricLabel: string | null): string {
  const first = body.replace(/\[\/?[A-Z]+(=[^\]]*)?\]/gi, '').split('\n').map(s => s.trim()).find(Boolean) ?? '';
  const short = first.length > 80 ? `${first.slice(0, 79).trimEnd()}…` : first;
  return `Задача РОПу: ${metricLabel ? `${metricLabel} — ` : ''}${short}`.slice(0, 250);
}

export interface RopDeptFigures {
  metricLabel: string;
  periodLabel: string;
  /** отдел(ы) РОПа и значение «Итого» по отделу */
  depts: { name: string; value: string }[];
  /** менеджеры отдела — значение за период, худшие первыми */
  managers: { name: string; value: string }[];
}

/** Описание задачи в Битриксе (BB-коды). */
export function ropTaskDescription(r: { body: string; figures: RopDeptFigures | null; taskerUrl: string; marker: string; creatorName: string }): string {
  const parts = [r.body.trim()];
  const f = r.figures;
  if (f) {
    const lines = [`[B]${f.metricLabel}[/B] за ${f.periodLabel}:`];
    for (const d of f.depts) lines.push(`• отдел ${d.name}: [B]${d.value}[/B]`);
    if (f.managers.length) lines.push(`По менеджерам: ${f.managers.map(m => `${m.name} — ${m.value}`).join('; ')}`);
    parts.push(lines.join('\n'));
  }
  parts.push(`Поставил: ${r.creatorName}. Сдать — с отчётом «Что сделано»: задачу принимает постановщик.`);
  parts.push(`[URL=${r.taskerUrl}]Открыть в Задачнике[/URL]`);
  parts.push(`[COLOR=#999999]${r.marker}[/COLOR]`);
  return parts.join('\n\n');
}

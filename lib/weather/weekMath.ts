// Чистая арифметика недель погодного опроса (без БД/сети — проверяется scripts/assert-weather-week.ts).
// Недели — МСК, пн–вс; week_start — понедельник (YYYY-MM-DD).

/** Календарная дата МСК момента `now` (YYYY-MM-DD). Не UTC: пн 02:00 МСК — это ещё вс по UTC. */
export function mskDateOf(now: Date): string {
  return now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Moscow' });
}

/** Понедельник недели, которой принадлежит дата YYYY-MM-DD. */
export function mondayOf(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
  return t.toISOString().slice(0, 10);
}

export function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export const fmtRu = (ymd: string): string => `${ymd.slice(8, 10)}.${ymd.slice(5, 7)}`;

/** Пятничный вопрос («вдвоём») — про ТЕКУЩУЮ неделю МСК. */
export const weekOfFridayAsk = (now: Date): string => mondayOf(mskDateOf(now));
/** Понедельничный вопрос — про ПРОШЛУЮ неделю МСК. */
export const weekOfMondayAsk = (now: Date): string => mondayOf(addDaysYmd(mskDateOf(now), -7));

export interface PendingQuestion { id: string; city: string; weekStart: string; askedAt: Date }

/** Вопросы, заданные одним тиком планировщика (два города у одного человека), — в пределах этого окна. */
const SAME_BATCH_MS = 30 * 60_000;

/**
 * На какой вопрос отвечает человек. Инцидент 04.12 (СПБ): раньше брался САМЫЙ СТАРЫЙ неотвеченный
 * вопрос за 10 дней — висел неотвеченный пн-перезапрос про неделю 23.11, и ответ на пятничный вопрос
 * про 30.11 лёг в 23.11, а 30.11 осталась «без ответа» → в пн бот соврал «ответа не дождался».
 * Теперь — ПОСЛЕДНИЙ заданный вопрос (на него человек и отвечает); старые неотвеченные им вытеснены.
 * Внутри одного тика (вопросы по двум городам ушли разом) — по очереди: раньшая неделя, затем город.
 */
export function pickAnswerTarget<T extends PendingQuestion>(pending: readonly T[]): T | null {
  if (!pending.length) return null;
  const latest = Math.max(...pending.map(p => p.askedAt.getTime()));
  const batch = pending.filter(p => latest - p.askedAt.getTime() <= SAME_BATCH_MS);
  batch.sort((a, b) => a.weekStart.localeCompare(b.weekStart) || a.city.localeCompare(b.city));
  return batch[0];
}

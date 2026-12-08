// Срок задачи — чистая логика общего пикера (БЧ, Задачник; ТЗ единого канбана 08.12). Всё ПО МОСКВЕ,
// независимо от часового пояса браузера: у Осипова браузер/приложение Битрикса в UTC, «на доработку до 16:00»
// уходило в задачу как 19:00 МСК (собрание РОПов 18.11 + Осипов 19.11). Поэтому «сейчас» сдвигаем на +3 ч
// и читаем поля getUTC*, а строку поля переводим в ISO через явный «+03:00» (mskInputToIso).
// Значение поля — строка «YYYY-MM-DDTHH:mm» = московское время.
//
// Быстрые кнопки (владелец 08.12: «Возвращено на доработку… Новый срок 17:50» при возврате в 17:16 — 34 минуты
// на пять вопросов; переназначение в 14:28 давало 15:28 и вечером задача уже просрочена):
// - «Сегодня» — сегодня в 17:50 (или выбранное время), и ТОЛЬКО если до срока не меньше 2 часов; иначе кнопка
//   неактивна с подсказкой «выберите Завтра». Никаких «через час».
// - «Завтра» / «+3 дня» / «+7 дней» — 17:50 (или выбранное время), а не «то же время суток, что сейчас».
//   Если день выпадает на субботу/воскресенье — переносится на понедельник (в пятницу «Завтра» = понедельник).
//   Выходной можно выбрать вручную календарём.

export const MSK_MS = 3 * 3600_000;
/** Конец рабочего дня — время по умолчанию у быстрых кнопок. */
export const END_OF_DAY = '17:50';
/** Минимальный запас до срока у кнопки «Сегодня» (и у времени, выбранного без дня), минут. */
export const MIN_LEAD_MIN = 120;

export type QuickKey = 'today' | 'tomorrow' | 'plus3' | 'plus7';
export const QUICK: { key: QuickKey; days: number; label: string }[] = [
  { key: 'today', days: 0, label: 'Сегодня' }, { key: 'tomorrow', days: 1, label: 'Завтра' },
  { key: 'plus3', days: 3, label: '+3 дня' }, { key: 'plus7', days: 7, label: '+7 дней' },
];

const pad = (n: number) => String(n).padStart(2, '0');
/** «Сейчас» по Москве: поля getUTC* = московские дата и время. */
export const mskNow = (now = Date.now()) => new Date(now + MSK_MS);
export const dayStr = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
export const hm = (min: number) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
export const addDays = (day: string, n: number) => dayStr(new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400_000));
/** 0 — вс … 6 — сб (для строки дня «YYYY-MM-DD»). */
export const weekday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();
export const todayMsk = (now = Date.now()) => dayStr(mskNow(now));

/** Строка поля (московское время) → ISO для API. Пусто — undefined. */
export const mskInputToIso = (v: string) => (v ? new Date(`${v}:00+03:00`).toISOString() : undefined);
/** Строка поля → миллисекунды (московское время). */
export const fieldMs = (v: string) => Date.parse(`${v}:00+03:00`);

/** Суббота/воскресенье → понедельник. */
export function workday(day: string): string {
  const wd = weekday(day);
  return wd === 6 ? addDays(day, 2) : wd === 0 ? addDays(day, 1) : day;
}

/** Хватает ли запаса до срока v (строка поля) от now: не меньше MIN_LEAD_MIN минут. */
export const enoughLead = (v: string, now = Date.now()) => fieldMs(v) - now >= MIN_LEAD_MIN * 60_000;

/** Срок для быстрой кнопки — строка поля по Москве; null — кнопка неактивна («Сегодня» без 2 часов запаса). */
export function quickDeadline(key: QuickKey, now = Date.now(), time = END_OF_DAY): string | null {
  const q = QUICK.find(x => x.key === key)!;
  const today = todayMsk(now);
  if (q.days === 0) {
    const v = `${today}T${time}`;
    return enoughLead(v, now) ? v : null;
  }
  return `${workday(addDays(today, q.days))}T${time}`;
}

/** Срок по умолчанию (новая задача): «Сегодня», если успевает, иначе «Завтра». */
export const defaultDeadline = (now = Date.now()) => quickDeadline('today', now) ?? quickDeadline('tomorrow', now)!;

/** Время выбрано без дня: сегодня, если до него не меньше 2 часов, иначе ближайший рабочий день.
 *  allowPast (возврат той же задачи в ПП, ТЗ 03.12 п. 6) — всегда сегодня: прошедшее время = задача сразу просрочена. */
export function dayForTime(time: string, now = Date.now(), allowPast = false): string {
  const today = todayMsk(now);
  return allowPast || enoughLead(`${today}T${time}`, now) ? today : workday(addDays(today, 1));
}

/** Срок «прямо сейчас» (кнопка «Срок — сейчас (сразу в просрочку)» в режиме allowPast): строка поля по Москве. */
export function nowDeadline(now = Date.now()): string {
  const m = mskNow(now);
  return `${dayStr(m)}T${hm(m.getUTCHours() * 60 + m.getUTCMinutes())}`;
}

/** «чт, 20.11 в 16:00» — по Москве. */
export function humanDeadline(v: string): string {
  const d = new Date(`${v.slice(0, 10)}T12:00:00Z`);
  const wd = d.toLocaleDateString('ru-RU', { weekday: 'short', timeZone: 'UTC' });
  return `${wd}, ${v.slice(8, 10)}.${v.slice(5, 7)} в ${v.slice(11, 16)}`;
}

/** Словами относительно сейчас: «сегодня», «завтра», «через 3 дня» + сколько осталось, если меньше суток. */
export function relativeDeadline(v: string, now = Date.now()): string {
  const today = todayMsk(now);
  const day = v.slice(0, 10);
  const days = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400_000);
  const left = fieldMs(v) - now;
  if (left < 0) return 'уже прошло';
  const word = days === 0 ? 'сегодня' : days === 1 ? 'завтра' : days === 2 ? 'послезавтра' : `через ${days} ${plural(days, 'день', 'дня', 'дней')}`;
  if (left >= 24 * 3600_000) return word;
  const h = Math.floor(left / 3600_000), m = Math.floor((left % 3600_000) / 60_000);
  return `${word}, осталось ${h ? `${h} ч ` : ''}${m} мин`;
}

function plural(n: number, one: string, few: string, many: string) {
  const a = n % 10, b = n % 100;
  return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many;
}

// Срок задачи — чистая логика общего пикера (БЧ, Задачник; ТЗ единого канбана 08.12). Всё ПО МОСКВЕ,
// независимо от часового пояса браузера: у Осипова браузер/приложение Битрикса в UTC, «на доработку до 16:00»
// уходило в задачу как 19:00 МСК (собрание РОПов 18.11 + Осипов 19.11). Поэтому «сейчас» сдвигаем на +3 ч
// и читаем поля getUTC*, а строку поля переводим в ISO через явный «+03:00» (mskInputToIso).
// Значение поля — строка «YYYY-MM-DDTHH:mm» = московское время.
//
// Быстрые кнопки (владелец 08.12: «Возвращено на доработку… Новый срок 17:50» при возврате в 17:16 — 34 минуты
// на пять вопросов; переназначение в 14:28 давало 15:28 и вечером задача уже просрочена):
// - «Сегодня» — сегодня в 17:50 (или выбранное время). Никаких «через час».
//   С 08.12 по 14.12 «Сегодня» гасло, если до срока меньше 2 часов, — ОТМЕНЕНО владельцем 14.12 («Не могу ставить
//   задачи день в день в БЧ после 16:00» → «Да пусть ставят на любое время. Хоть в прошлое»): «Сегодня» доступно
//   всегда, время без дня — на сегодня, мало времени (< 2 ч) или срок в прошлом — только видимое предупреждение.
// - «Завтра» / «+3 дня» / «+7 дней» — 17:50 (или выбранное время), а не «то же время суток, что сейчас».
//   Если день выпадает на субботу/воскресенье — переносится на понедельник (в пятницу «Завтра» = понедельник).
//   Выходной можно выбрать вручную календарём.
//   Подпись кнопки не врёт (смех владельца 11.12: «у него "завтра" наступает только через 3 дня»): перенесённый на
//   понедельник день подписан днём недели («Пн · 14.12»), а кнопка с той же датой, что у кнопки левее (или у своей
//   кнопки канбана, «До конца окна»), не показывается — в пятницу «Сегодня · 11.12 / Пн · 14.12 / +7 дней · 18.12».

export const MSK_MS = 3 * 3600_000;
/** Конец рабочего дня — время по умолчанию у быстрых кнопок. */
export const END_OF_DAY = '17:50';
/** Меньше этого запаса до срока — предупреждение «мало времени на ответ» (не запрет, владелец 14.12), минут. */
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

/** Срок для быстрой кнопки — строка поля по Москве. «Сегодня» — всегда сегодня, даже если время уже прошло (14.12). */
export function quickDeadline(key: QuickKey, now = Date.now(), time = END_OF_DAY): string {
  const q = QUICK.find(x => x.key === key)!;
  const today = todayMsk(now);
  if (q.days === 0) return `${today}T${time}`;
  return `${workday(addDays(today, q.days))}T${time}`;
}

const WD_SHORT = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const WD_ACC = ['воскресенье', 'понедельник', 'вторник', 'среду', 'четверг', 'пятницу', 'субботу'];

export interface QuickButton { key: QuickKey; label: string; value: string; hint?: string }

/**
 * Быстрые кнопки дня для пикера: честная подпись и без дублей дат.
 * takenDays — дни своих кнопок канбана (ПП: «До конца окна»): быстрая кнопка с тем же днём не нужна.
 */
export function quickButtons(now = Date.now(), time = END_OF_DAY, takenDays: string[] = []): QuickButton[] {
  const today = todayMsk(now);
  const seen = new Set(takenDays);
  const out: QuickButton[] = [];
  for (const q of QUICK) {
    const value = quickDeadline(q.key, now, time);
    const day = value.slice(0, 10);
    if (seen.has(day)) continue;
    seen.add(day);
    const cal = addDays(today, q.days);
    out.push(day === cal
      ? { key: q.key, label: q.label, value }
      : { key: q.key, label: WD_SHORT[weekday(day)], value,
          hint: `«${q.label}» выпадает на ${WD_ACC[weekday(cal)]} — срок переносится на ${WD_ACC[weekday(day)]}` });
  }
  return out;
}

/** Срок по умолчанию (новая задача): сегодня 17:50, если ещё не наступило, иначе «Завтра» 17:50.
 *  Это только подстановка — выбрать «Сегодня» можно в любое время (14.12). */
export function defaultDeadline(now = Date.now()): string {
  const today = quickDeadline('today', now);
  return fieldMs(today) > now ? today : quickDeadline('tomorrow', now);
}

/** Время выбрано без дня — на сегодня, даже если оно уже прошло (владелец 14.12: «хоть в прошлое»;
 *  до 14.12 — завтра при запасе меньше 2 ч). */
export const dayForTime = (_time: string, now = Date.now()) => todayMsk(now);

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

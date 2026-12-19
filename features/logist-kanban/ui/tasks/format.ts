// Подписи и форматирование задач-запросов логистам v2 (общие для доски, карточки, вкладки сделки и ЛК).
import { LOGIST_COLUMNS, type BxTaskStatus, type LogistBoardColumnKey, type LogistColumnKey, type LogistDealOutcome, type LogistSection, type LogistTask } from '../../engine/tasks/contract';

export const BX_STATUS_LABEL: Record<BxTaskStatus, string> = {
  1: 'Новая', 2: 'Ждёт выполнения', 3: 'В работе', 4: 'Ждёт контроля', 5: 'Завершена', 6: 'Отложена', 7: 'Отклонена',
};

export const SECTION_LABEL: Record<LogistSection, string> = {
  request: 'Запрос', own: 'Свои задачи', debt: 'Дебиторка', couriers: 'Курьеры', correction: 'Коррекция',
};

// Цвета колонок — как шапки на доске Битрикса (17.12): новые — жёлтые, выполняются — голубые, сделаны — зелёные,
// завершены — серые, свои задачи — фиолетовые, остальные — серо-синие. Токены темы, не hex.
const STATUS_TONE: Record<LogistColumnKey, string> = {
  new: 'var(--color-warning)', in_work: 'var(--color-accent)', control: 'var(--color-positive)', done: 'var(--color-text-muted)',
};
const SECTION_TONE: Record<Exclude<LogistSection, 'request'>, string> = {
  own: '#8e7cc3', // «светло-фиолетовый 1» основной палитры: у темы такого токена нет
  debt: 'var(--color-text-secondary)', couriers: 'var(--color-text-secondary)', correction: 'var(--color-text-secondary)',
};

/** Цвет колонки доски / вкладки «Сделки». */
export function colTone(key: LogistBoardColumnKey | LogistDealOutcome): string {
  if (key === 'sold') return 'var(--color-positive)';
  if (key === 'lost') return 'var(--color-negative)';
  const [st] = key.split(':') as [string];
  if (st in STATUS_TONE) return STATUS_TONE[st as LogistColumnKey];
  return SECTION_TONE[key as keyof typeof SECTION_TONE] ?? 'var(--color-text-muted)';
}

/** Бейдж статуса в окне задачи — тем же словом, что колонка доски (в единственном числе), и цветом колонки. Отложенная
 *  (6) стоит в «Выполняются», отклонённая (7) — в «Завершены»: уточнение — после точки. */
const STATUS_ONE: Record<LogistColumnKey, string> = { new: 'Новая', in_work: 'Выполняется', control: 'Сделана', done: 'Завершена' };
export function statusChip(s: BxTaskStatus): { text: string; tone: string; hint: string } {
  const key = LOGIST_COLUMNS.find(c => (c.statuses as readonly number[]).includes(s))?.key ?? 'new';
  const extra = s === 6 ? ' · отложена' : s === 7 ? ' · отклонена' : '';
  return { text: `${STATUS_ONE[key]}${extra}`, tone: STATUS_TONE[key], hint: `Колонка «${LOGIST_COLUMNS.find(c => c.key === key)!.title}»: ${STATUS_HINT[key]}. В Битриксе — «${BX_STATUS_LABEL[s]}»` };
}

const STATUS_HINT: Record<LogistColumnKey, string> = {
  new: 'поставлена, логист ещё не начал',
  in_work: 'логист ищет цену и срок',
  control: 'ответ дан за период — менеджер принимает или возвращает',
  done: 'приняты и закрыты за выбранный период',
};
const KIND_HINT = { cheaper: 'В таблице товаров у позиции указана цена конкурента ниже нашей', supply: 'Цены конкурента ниже нашей нет — нужен расчёт снабженца' } as const;

/** Подсказка под заголовком колонки. */
export function colHint(key: LogistBoardColumnKey | LogistDealOutcome): string {
  switch (key) {
    case 'sold': return 'сделка по запросу продана';
    case 'lost': return 'сделка по запросу забракована';
    case 'own': return 'без проекта · логист исполнитель';
    case 'debt': return 'долги поставщиков · логист исполнитель';
    case 'couriers': return 'курьеры · логист постановщик';
    case 'correction': return 'заявки · логист постановщик';
  }
  // Тип запроса уже в заголовке колонки — подсказка только про статус (тип — в title колонки).
  const [st] = key.split(':') as [LogistColumnKey];
  return (STATUS_HINT[st] ?? '').replace(/^./, c => c.toUpperCase());
}

/** Что значит тип запроса — для title заголовка колонки. */
export function kindHint(key: LogistBoardColumnKey | LogistDealOutcome): string | undefined {
  const kind = key.split(':')[1] as keyof typeof KIND_HINT | undefined;
  return kind ? KIND_HINT[kind] : undefined;
}

/** Короткая подпись для чипа колонки на телефоне. */
const STATUS_SHORT: Record<LogistColumnKey, string> = { new: 'Новые', in_work: 'Выполняются', control: 'Сделаны', done: 'Завершены' };
/** Чип колонки на телефоне: статус и (у запросов) тип второй строкой. */
export function colShort(key: LogistBoardColumnKey | LogistDealOutcome, title: string): { main: string; sub: string | null } {
  const [st, kind] = key.split(':') as [LogistColumnKey, string | undefined];
  if (!kind) return { main: title, sub: null };
  return { main: STATUS_SHORT[st] ?? st, sub: kind === 'cheaper' ? 'есть цена дешевле' : 'запрос снабженцу' };
}

/** Просрочка «как в Битриксе»: «21 час», «6 месяцев»; null — срок не прошёл / нет / задача закрыта. */
export function overdueOf(t: Pick<LogistTask, 'deadlineAt' | 'bxStatus'>, now = Date.now()): string | null {
  if (!t.deadlineAt || t.bxStatus === 5 || t.bxStatus === 7) return null;
  const ms = now - Date.parse(t.deadlineAt);
  if (!(ms > 0)) return null;
  const min = ms / 60_000, h = min / 60, d = h / 24;
  if (min < 60) return plural(Math.max(1, Math.round(min)), 'минута', 'минуты', 'минут');
  if (h < 24) return plural(Math.round(h), 'час', 'часа', 'часов');
  if (d < 30) return plural(Math.round(d), 'день', 'дня', 'дней');
  if (d < 365) return plural(Math.round(d / 30), 'месяц', 'месяца', 'месяцев');
  return plural(Math.round(d / 365), 'год', 'года', 'лет');
}

export function plural(n: number, one: string, few: string, many: string): string {
  const a = n % 100, b = n % 10;
  const w = a >= 11 && a <= 14 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many;
  return `${n} ${w}`;
}

/** Рабочие часы → «~12 мин» / «3,5 ч» / «2,1 раб. дн.» (рабочий день — 9 ч). */
export function workSpan(h: number | null): string {
  if (h == null) return '—';
  if (h < 1) return `~${Math.round(h * 60)} мин`;
  if (h < 18) return `${(Math.round(h * 10) / 10).toLocaleString('ru-RU')} ч`;
  return `${(Math.round((h / 9) * 10) / 10).toLocaleString('ru-RU')} раб. дн.`;
}

/** Бейдж статуса для списков без колонок (вкладка сделки, ЛК). */
export function statusBadge(t: Pick<LogistTask, 'bxStatus' | 'waitingManager' | 'can'>, forManager = false): { text: string; cls: string } {
  if (t.bxStatus === 4) {
    return { text: forManager && (t.can.accept || t.can.return) ? 'Ответ пришёл — примите или верните' : 'Ждёт контроля менеджера', cls: 'bg-[color-mix(in_srgb,var(--color-positive)_14%,transparent)] text-[var(--color-positive)]' };
  }
  if (t.waitingManager) return { text: forManager ? 'Логист задал вопрос — ответьте в чате' : 'Вопрос менеджеру', cls: 'bg-[color-mix(in_srgb,var(--color-warning)_16%,transparent)] text-[var(--color-warning)]' };
  if (t.bxStatus === 5) return { text: 'Принят, закрыт', cls: 'bg-[var(--color-bg-hover)] text-[var(--color-text-secondary)]' };
  if (t.bxStatus === 7) return { text: 'Отклонён', cls: 'bg-[var(--color-bg-hover)] text-[var(--color-negative)]' };
  if (t.bxStatus === 3) return { text: 'Логист работает', cls: 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]' };
  if (t.bxStatus === 6) return { text: 'Отложен', cls: 'bg-[var(--color-bg-hover)] text-[var(--color-text-secondary)]' };
  return { text: 'Ждёт логиста', cls: 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]' };
}

const MSK = { timeZone: 'Europe/Moscow' } as const;

export function fmtDT(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleString('ru-RU', { ...MSK, day: '2-digit', month: '2-digit', ...(sameYear ? {} : { year: '2-digit' }), hour: '2-digit', minute: '2-digit' });
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('ru-RU', { ...MSK, day: '2-digit', month: '2-digit', year: '2-digit' });
}

/** «Иван Петров» → «Иван П.» (имена из Битрикса — «Имя Фамилия») */
export function shortName(n: string | null | undefined): string {
  if (!n) return '—';
  const [a, b] = n.trim().split(/\s+/);
  return b ? `${a} ${b[0]}.` : a;
}

export const money = (n: number | null | undefined) => (n == null ? '—' : `${Math.round(n).toLocaleString('ru-RU')} ₽`);

/** Заголовок карточки: «Товарная группа · объём»; свободный текст — как есть. */
export function headline(t: Pick<LogistTask, 'title'>): string {
  const x = t.title;
  if (x.free || !x.productGroup) return x.raw || 'Без названия';
  return [x.productGroup, x.volume].filter(Boolean).join(' · ');
}

/** «Ост. 3 ч» / «просрочена на 2 ч» — по сроку задачи. */
export function deadlineText(t: Pick<LogistTask, 'deadlineAt' | 'overdue' | 'bxStatus'>): { text: string; late: boolean } | null {
  if (!t.deadlineAt || t.bxStatus === 5 || t.bxStatus === 7) return null;
  const ms = Date.parse(t.deadlineAt) - Date.now();
  if (Number.isNaN(ms)) return null;
  const h = Math.abs(ms) / 3600_000;
  const span = h < 1 ? `${Math.max(1, Math.round(h * 60))} мин` : h < 48 ? `${Math.round(h)} ч` : `${Math.round(h / 24)} дн`;
  return t.overdue || ms < 0 ? { text: `просрочена на ${span}`, late: true } : { text: `срок через ${span}`, late: false };
}

/** Данные задачи для подстановки в шаблоны ответа (TemplatePicker). */
export function templateContext(t: LogistTask) {
  return {
    // Имена из Битрикса — «Имя Фамилия»: в обращении — имя.
    manager_name: t.manager?.name?.trim().split(/\s+/)[0] || null,
    deal_id: t.deal?.id ?? null,
    deal_url: t.deal?.url ?? null,
    product_group: t.title.productGroup,
    volume: t.title.volume,
    address: t.title.pickup ? null : t.title.address,
    logist_name: t.logist?.name ?? null,
    groupId: t.project.id || null,
  };
}

/** Портал Битрикса (origin) — по ссылке задачи. */
export function portalOf(url: string | null | undefined): string | null {
  try { return url ? new URL(url).origin : null; } catch { return null; }
}

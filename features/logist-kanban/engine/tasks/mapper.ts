// Чистые функции движка задач-запросов логистам (без БД и сети — их проверяет __tests__/assert-tasks.ts):
// разбор заголовка БП, статус → колонка, что доступно смотрящему (can), «ждёт ответа менеджера», циклы.
import type { BxTaskStatus, LogistActionType, LogistBoardColumnKey, LogistCan, LogistColumnKey, LogistRequestKind, LogistSection, LogistTitle } from './contract';
import { LOGIST_COLUMNS } from './contract';

// ── заголовок ───────────────────────────────────────────────────────────────

/** Объём: «24 м3», «1,25 м3», «500 шт», «40 лист», «3 поддон», «100 мешок (2)», «20-30 м3», «Не назвал объём».
 *  Правило по 962 реальным заголовкам 20.11–04.12: часть начинается с числа и не похожа на адрес (нет «, текст»:
 *  «12, улица …» — адрес; «1,25 м3» — объём). Единицы и хвосты («(2)», «Гостбетон») свободные. */
export function looksVolume(part: string): boolean {
  const s = part.trim();
  if (/^не\s+назвал[аи]?\s+объ[её]м/i.test(s)) return true;
  return /^\d/.test(s) && !/,\s*[^\d\s]/.test(s) && s.length <= 60;
}

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

/** «Париж…» в адресе сделки = самовывоз (правило проекта, 23,7 тыс. сделок). */
export function isPickupText(address: string | null | undefined): boolean {
  return !!address && /^\s*париж(?![а-яё])/i.test(address);
}

/**
 * Заголовок задачи БП: «Товарная группа | объём | адрес…» (адрес обрезан «…»; бывает без объёма/адреса).
 * Не похоже на формат БП (одна часть, менеджер переписал) — free: true, всё в raw.
 */
export function parseTitle(raw: string | null | undefined): LogistTitle {
  const r = String(raw ?? '');
  const parts = r.split('|').map(clean).filter(Boolean);
  const free = (): LogistTitle => ({ raw: r, productGroup: null, volume: null, address: null, pickup: false, free: true });
  if (parts.length < 2) return free();
  const [group, ...rest] = parts;
  if (/^\d/.test(group) || looksVolume(group)) return free(); // начинается с объёма/числа: не формат БП
  let volume: string | null = null;
  if (rest.length && looksVolume(rest[0])) volume = rest.shift()!;
  const address = rest.length ? rest.join(' | ') : null;
  return { raw: r, productGroup: group, volume, address, pickup: isPickupText(address), free: false };
}

// ── статус и колонки ────────────────────────────────────────────────────────

/** STATUS/REAL_STATUS Битрикса → 1..7. Мета-статусы открытой задачи (−1 просрочена, −2 не просмотрена,
 *  −3 почти просрочена) — «ждёт выполнения» (2): это открытая не начатая задача. */
export function normStatus(status: unknown, realStatus?: unknown): BxTaskStatus {
  const r = Number(realStatus);
  if (r >= 1 && r <= 7) return r as BxTaskStatus;
  const s = Number(status);
  if (s >= 1 && s <= 7) return s as BxTaskStatus;
  return 2;
}

export function columnOf(status: BxTaskStatus): LogistColumnKey {
  for (const c of LOGIST_COLUMNS) if ((c.statuses as readonly number[]).includes(status)) return c.key;
  return 'new';
}

/** Колонка доски: запрос — «статус:тип» (тип неизвестен — «запрос снабженцу»), остальное — свой раздел. */
export function boardColumnOf(t: { section: LogistSection; column: LogistColumnKey; requestKind: LogistRequestKind | null }): LogistBoardColumnKey {
  return t.section === 'request' ? `${t.column}:${t.requestKind ?? 'supply'}` : t.section;
}

/** Поля типа запроса: БП ставит РОВНО одно из них (сверено 17.12: 1628 из 1638 задач месяца, у 10 ручных — ни одного). */
export const KIND_UF = ['UF_DEAL_STATUS_HAS_BETTER_PRICE_TIME', 'UF_DEAL_STATUS_SENT_REQUEST_TIME'];

/** Тип запроса по полям БП; null — полей нет (задача поставлена руками) → решает описание (description.ts requestMetaOf). */
export function kindOfUf(t: { ufDealStatusHasBetterPriceTime?: string | null; ufDealStatusSentRequestTime?: string | null }): LogistRequestKind | null {
  if (t.ufDealStatusHasBetterPriceTime) return 'cheaper';
  if (t.ufDealStatusSentRequestTime) return 'supply';
  return null;
}

export const isClosed = (s: BxTaskStatus) => s === 5 || s === 7;
/** Открыта и логист может работать (не «ждёт контроля», не закрыта). */
export const isWorkable = (s: BxTaskStatus) => s === 1 || s === 2 || s === 3 || s === 6;

// ── что доступно смотрящему ─────────────────────────────────────────────────

export interface CanViewer {
  me: string | null;
  all: boolean;
  isLogist: boolean;
  isLogistLead: boolean;
  /** Проекты, задачи которых логист видит целиком (свои проекты). */
  groupIds: ReadonlySet<number>;
}

export interface CanTask {
  groupId: number;
  status: BxTaskStatus;
  responsibleId: string | null;
  createdBy: string | null;
  /** Не запрос (свои/дебиторка/курьеры/коррекция): «взять» и «переназначить» — только в Битриксе (там своя логика
   *  исполнителей, логист руководителя не назначает); ответ/вопрос — исполнитель, принять/вернуть — постановщик. */
  section?: LogistSection;
}

/**
 * Права на действия. Видимость (canSeeTask) проверяется ОТДЕЛЬНО и раньше — сюда приходят только видимые задачи.
 * Ответ/вопрос — только исполнитель (KPI логиста и автор в истории задачи — он сам); принять/вернуть — только
 * постановщик (у задач БП контроль постановщика); переназначить — руководитель логистов.
 */
export function canOf(t: CanTask, v: CanViewer): LogistCan {
  const me = v.me;
  const mine = !!me && t.responsibleId === me;
  const creator = !!me && t.createdBy === me;
  const lead = v.isLogistLead || v.all;
  const logistHere = v.isLogist && v.groupIds.has(t.groupId);
  const request = (t.section ?? 'request') === 'request';
  return {
    take: request && !!me && !mine && isWorkable(t.status) && (logistHere || lead),
    message: true,
    answer: mine && isWorkable(t.status),
    ask: mine && isWorkable(t.status),
    return: creator && t.status === 4,
    accept: creator && t.status === 4,
    competitor: request && creator && !isClosed(t.status),
    reassign: request && lead && !isClosed(t.status),
  };
}

// ── «ждёт ответа менеджера» ─────────────────────────────────────────────────

export interface ChatTailMsg { authorId: string; system: boolean; at: string }

/** Последнее живое (не системное) сообщение — от исполнителя, и он не постановщик; задача открыта и в работе у логиста. */
export function waitingManagerOf(status: BxTaskStatus, responsibleId: string | null, createdBy: string | null, tail: readonly ChatTailMsg[]): boolean {
  if (!isWorkable(status) || !responsibleId || responsibleId === createdBy) return false;
  const last = [...tail].filter(m => !m.system && m.authorId !== '0').sort((a, b) => a.at.localeCompare(b.at)).pop();
  return !!last && last.authorId === responsibleId;
}

// ── циклы по переходам статуса ──────────────────────────────────────────────

export interface StatusMove { at: string; from: number; to: number }

const OPEN = new Set([1, 2, 3, 6, -1, -2, -3]);

/** Циклы как у Панели снабжения: ответ = переход в 4, возврат = 4 → открыта. n = 1 + возвраты. */
export function cyclesOf(moves: readonly StatusMove[] | null): {
  n: number; returns: number | null; firstAnswerAt: string | null; lastAnswerAt: string | null; startedAt: string | null; reopenedAt: string | null;
} {
  if (!moves) return { n: 1, returns: null, firstAnswerAt: null, lastAnswerAt: null, startedAt: null, reopenedAt: null };
  const s = [...moves].sort((a, b) => a.at.localeCompare(b.at));
  const answers = s.filter(m => m.to === 4 && m.from !== 4);
  const returns = s.filter(m => m.from === 4 && OPEN.has(m.to)).length;
  // Возобновление (плитка «Возобновлённые»): из «ждёт контроля» или закрытой — обратно в открытую.
  const reopened = s.filter(m => (m.from === 4 || m.from === 5 || m.from === 7) && OPEN.has(m.to));
  return {
    n: 1 + returns, returns, firstAnswerAt: answers[0]?.at ?? null, lastAnswerAt: answers.at(-1)?.at ?? null,
    startedAt: s.find(m => m.to === 3 && m.from !== 3)?.at ?? null, reopenedAt: reopened.at(-1)?.at ?? null,
  };
}

// ── плитки-метрики ──────────────────────────────────────────────────────────

/** Медиана (null — пусто). */
export function median(xs: readonly number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// ── поиск ───────────────────────────────────────────────────────────────────

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е');

/** q: число — id задачи или сделки; иначе подстрока заголовка/заказчика/людей. */
export function matchesQuery(q: string, t: { id: number; dealId: number | null; haystack: string[] }): boolean {
  const s = q.trim();
  if (!s) return true;
  if (/^\d{3,12}$/.test(s)) return String(t.id) === s || String(t.dealId ?? '') === s;
  const n = norm(s);
  return t.haystack.some(h => norm(h).includes(n));
}

// ── действие на свежем статусе ──────────────────────────────────────────────

/** Чистая проверка «что делать» по свежему статусу: null — выполнять; строка — noop (статус уже сменили). */
export function noopReason(type: LogistActionType, t: { bxStatus: BxTaskStatus; logistId: string | null }, me: string | null): string | null {
  const s = t.bxStatus;
  switch (type) {
    case 'take': return me && t.logistId === me && !isClosed(s) ? 'Задача уже на вас' : isClosed(s) ? 'Задача уже завершена в Битриксе' : s === 4 ? 'Задача уже ждёт контроля — ответ дан' : null;
    case 'answer': return s === 4 ? 'Ответ уже дан — задача ждёт контроля менеджера' : isClosed(s) ? 'Задача уже завершена в Битриксе' : null;
    case 'ask': return isClosed(s) ? 'Задача уже завершена в Битриксе' : null;
    case 'accept': return isClosed(s) ? 'Задача уже принята и закрыта' : isWorkable(s) ? 'Задачу уже вернули в работу' : null;
    case 'return': return isClosed(s) ? 'Задача уже закрыта — вернуть можно в Битриксе (возобновить)' : isWorkable(s) ? 'Задача уже в работе' : null;
    case 'competitor':
    case 'reassign': return isClosed(s) ? 'Задача уже завершена в Битриксе' : null;
    default: return null;
  }
}

// ── период на доске ─────────────────────────────────────────────────────────

/** Попадает ли задача на доску при выбранном периоде. «Завершены» — закрыты в периоде; «Сделаны» (ждут контроля) —
 *  перешли в этот статус в периоде (STATUS_CHANGED_DATE; нет — последний ответ / изменение), как в Битриксе (владелец
 *  17.12: старые неподтверждённые менеджером ответы доску не засоряют). Новые и в работе, а также не-запросы — всегда. */
export function onBoardInPeriod(
  t: { section: LogistSection; column: LogistColumnKey; closedAt: string | null; changedAt: string | null; statusChangedAt?: string | null; cycles: { lastAnswerAt: string | null } },
  inPeriod: (iso: string | null | undefined) => boolean,
): boolean {
  if (t.section !== 'request') return true;
  if (t.column === 'done') return inPeriod(t.closedAt);
  if (t.column === 'control') return inPeriod(t.statusChangedAt ?? t.cycles.lastAnswerAt ?? t.changedAt);
  return true;
}

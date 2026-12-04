// Разбор задачи Битрикса в снимок и снимка — в строку журнала. Чистые функции, без БД и сети.
//
// Ключи у Битрикса двух видов: tasks.task.get / tasks.task.list отдают camelCase (status — реальный, subStatus —
// мета), а событийный поток sa.bitrix_task_payload_raw — UPPER_CASE (task.item.getdata: STATUS — мета-статус,
// REAL_STATUS — реальный). Мета-статусы −1 (просрочена), −2 (не просмотрена), −3 (почти просрочена) значат «открыта».
// Название/описание задачи не читаются вовсе.
import { DONE_STATUSES, OPEN_STATUSES, OPEN_UNKNOWN, type JournalRow, type JournalSource, type KnownState, type TaskSnapshot } from './contract';

type Raw = Record<string, unknown>;

const pick = (r: Raw, ...keys: string[]): unknown => {
  for (const k of keys) if (r[k] !== undefined && r[k] !== null && r[k] !== '') return r[k];
  return null;
};

const intOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** Дата Битрикса («2026-12-04T10:00:00+03:00», иногда «04.12.2026 10:00:00») → ISO; мусор → null. */
export function bxDate(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v).trim();
  const ru = /^(\d\d)\.(\d\d)\.(\d{4})(?: (\d\d):(\d\d)(?::(\d\d))?)?$/.exec(s);
  if (ru) {
    // русский формат без зоны — время портала, МСК
    const ms = Date.UTC(+ru[3]!, +ru[2]! - 1, +ru[1]!, +(ru[4] ?? 0) - 3, +(ru[5] ?? 0), +(ru[6] ?? 0));
    return new Date(ms).toISOString();
  }
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Статус: первый реальный (1..7) среди кандидатов; только мета (<0) — OPEN_UNKNOWN; ничего — null. */
export function parseStatus(r: Raw): number | null {
  const cands = ['REAL_STATUS', 'realStatus', 'status', 'STATUS', 'subStatus', 'SUB_STATUS'].map(k => r[k]);
  let meta = false;
  for (const c of cands) {
    if (c === null || c === undefined || c === '') continue;
    const n = Number(c);
    if (!Number.isInteger(n)) continue;
    if (n >= 1 && n <= 7) return n;
    if (n < 0) meta = true;
  }
  return meta ? OPEN_UNKNOWN : null;
}

/** Задача Битрикса (любой из двух видов ключей) → снимок. */
export function parseBxTask(r: Raw | null | undefined, fallbackTaskId?: number): TaskSnapshot | null {
  if (!r || typeof r !== 'object') return null;
  const taskId = intOrNull(pick(r, 'id', 'ID')) ?? fallbackTaskId ?? null;
  if (!taskId) return null;
  return {
    taskId,
    groupId: intOrNull(pick(r, 'groupId', 'GROUP_ID')),
    status: parseStatus(r),
    responsibleId: intOrNull(pick(r, 'responsibleId', 'RESPONSIBLE_ID')),
    createdBy: intOrNull(pick(r, 'createdBy', 'CREATED_BY')),
    createdAt: bxDate(pick(r, 'createdDate', 'CREATED_DATE')),
    changedBy: intOrNull(pick(r, 'changedBy', 'CHANGED_BY')),
    changedAt: bxDate(pick(r, 'changedDate', 'CHANGED_DATE')),
    statusChangedBy: intOrNull(pick(r, 'statusChangedBy', 'STATUS_CHANGED_BY')),
    statusChangedAt: bxDate(pick(r, 'statusChangedDate', 'STATUS_CHANGED_DATE')),
    closedAt: bxDate(pick(r, 'closedDate', 'CLOSED_DATE')),
    chatId: intOrNull(pick(r, 'chatId', 'CHAT_ID')),
  };
}

const isOpen = (s: number | null) => s !== null && (s === OPEN_UNKNOWN || OPEN_STATUSES.has(s));

/**
 * Снимок против последнего известного состояния → строка журнала или null (ничего не поменялось).
 * Мета-статус «открыта» при известном открытом статусе — не изменение; при известном 4/5 — возобновление (→ 2).
 * Момент: для смены статуса — STATUS_CHANGED_DATE, иначе CHANGED_DATE; не раньше последнего известного момента.
 */
export function diffSnapshot(
  known: KnownState | null, snap: TaskSnapshot, source: JournalSource,
  o: { event?: string | null; sourceRef?: number | null; fallbackAt: string },
): JournalRow | null {
  let to = snap.status;
  if (to === OPEN_UNKNOWN) {
    if (known && isOpen(known.status)) to = known.status;
    else to = known && known.status !== null && DONE_STATUSES.has(known.status) ? 2 : OPEN_UNKNOWN;
  }
  if (to === null) to = known?.status ?? null;
  const statusChanged = known ? to !== known.status && to !== null : to !== null;
  const respTo = snap.responsibleId ?? known?.responsibleId ?? null;
  const respChanged = known ? respTo !== known.responsibleId : respTo !== null;
  if (!statusChanged && !respChanged) return null;
  if (to === OPEN_UNKNOWN && !known) to = 2; // впервые и известно лишь «открыта» — считаем «ждёт выполнения»
  let at = statusChanged
    ? (known ? snap.statusChangedAt ?? snap.changedAt : snap.statusChangedAt ?? snap.createdAt ?? snap.changedAt)
    : snap.changedAt;
  at = at ?? o.fallbackAt;
  if (known?.at && at < known.at) at = known.at;
  return {
    taskId: snap.taskId, groupId: snap.groupId, at,
    statusFrom: known ? known.status : null, statusTo: to,
    responsibleFrom: known ? known.responsibleId : null, responsibleTo: respTo,
    changedBy: statusChanged ? snap.statusChangedBy ?? snap.changedBy : snap.changedBy,
    source, sourceRef: o.sourceRef ?? null, event: o.event ?? null,
  };
}

/** Строка sa.bitrix_task_payload_raw (только нужные поля prev/task, без названий) → снимок «до», снимок «после». */
export interface PayloadRow {
  id: number;
  taskId: number;
  event: string;
  receivedAt: string;
  prev: Raw | null;
  task: Raw | null;
}

/**
 * Переход из строки payload_raw. prev есть — «было» берём из него (точнее нашего журнала); prev нет — возвращаем
 * known = undefined, и вызывающий сравнивает с последним состоянием журнала.
 */
export function payloadTransition(p: PayloadRow, groupId: number | null): { snap: TaskSnapshot; known: KnownState | null | undefined } | null {
  const snap = parseBxTask(p.task, p.taskId);
  if (!snap) return null;
  if (snap.groupId === null) snap.groupId = groupId;
  if (p.event.toUpperCase() === 'ONTASKADD') return { snap, known: null };
  const prev = parseBxTask(p.prev, p.taskId);
  if (!prev || (prev.status === null && prev.responsibleId === null)) return { snap, known: undefined };
  return { snap, known: { status: prev.status, responsibleId: prev.responsibleId, at: null } };
}

const DEDUP_WINDOW_MS = 15 * 60_000;

/**
 * Дубль ли переход среди соседей той же задачи (наш вебхук и payload_raw видят одно изменение с разницей до 5 мин,
 * бывает и наоборот): смена статуса — у соседа в ±15 мин тот же «стал»; смена исполнителя — тот же новый исполнитель.
 */
export function isDuplicate(row: JournalRow, neighbours: readonly JournalRow[]): boolean {
  const t = Date.parse(row.at);
  const near = neighbours.filter(n => n.taskId === row.taskId && Math.abs(Date.parse(n.at) - t) <= DEDUP_WINDOW_MS);
  const statusChanged = row.statusTo !== null && row.statusTo !== row.statusFrom;
  const respChanged = row.responsibleTo !== row.responsibleFrom;
  const statusDup = !statusChanged || near.some(n => n.statusTo === row.statusTo && n.statusTo !== n.statusFrom);
  const respDup = !respChanged || near.some(n => n.responsibleTo === row.responsibleTo && n.responsibleTo !== n.responsibleFrom);
  return statusDup && respDup;
}

/** Последнее известное состояние по журналу (строки любой сортировки). */
export function knownFromJournal(rows: readonly JournalRow[]): KnownState | null {
  if (!rows.length) return null;
  const last = [...rows].sort((a, b) => a.at.localeCompare(b.at))[rows.length - 1]!;
  return { status: last.statusTo, responsibleId: last.responsibleTo, at: last.at };
}

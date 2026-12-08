// Кэш результатов /api/reports/run + склейка одинаковых одновременных запусков
// (задача 08.12 «Монолитика долго грузит отчёты»).
//
// Ключ строит роут: хеш нормализованного тела + срез доступа сессии (РОП не получит
// чужое) + версия каталога метрик + «сегодня» МСК. Здесь — только хранилище:
//  - LRU с потолком по числу записей и по памяти (прод — одна VM на 4 ГБ);
//  - TTL на запись (роут решает: период захватывает сегодня/вчера — минуты, прошлое — часы);
//  - single-flight: пока первый запрос считает, такие же ждут его результат, а не
//    запускают второй такой же расчёт (утром «Базовый минимум» открывают десятки человек).
// Хранится уже сериализованный JSON (без meta): размер известен точно, ответ на попадание
// не тратит время на повторную сериализацию.
import { createHash } from 'crypto';

const MAX_ENTRIES = Number(process.env.REPORTS_CACHE_MAX_ENTRIES) || 200;
const MAX_BYTES = (Number(process.env.REPORTS_CACHE_MAX_MB) || 150) * 1024 * 1024;

/** Результат расчёта: JSON без meta + части meta, принадлежащие результату (состав пачки). */
export interface RunResult {
  /** JSON ответа без meta: '{"rows":…}'. */
  body: string;
  meta?: Record<string, unknown>;
}

export interface CachedRun extends RunResult {
  storedAt: number;
  expiresAt: number;
  /** Когда начался расчёт (для «новее/старее» при гонке с fresh). */
  computedFrom: number;
  bytes: number;
}

declare global {
  // eslint-disable-next-line no-var
  var __analsteroidReportRunCache: { entries: Map<string, CachedRun>; bytes: number; inflight: Map<string, Flight> } | undefined;
}

// globalThis — как у пулов: чанки Next и HMR иначе плодят по копии кэша.
const store = (globalThis.__analsteroidReportRunCache ??= { entries: new Map(), bytes: 0, inflight: new Map() });

export function hashKey(parts: unknown): string {
  return createHash('sha1').update(stableStringify(parts)).digest('hex');
}

/** JSON с отсортированными ключами объектов: {a,b} и {b,a} — один ключ кэша. */
export function stableStringify(v: unknown): string {
  if (v === undefined) return 'null';
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v instanceof Set) return stableStringify([...v].map(String).sort());
  const obj = v as Record<string, unknown>;
  return `{${Object.keys(obj).filter(k => obj[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

function drop(key: string): void {
  const e = store.entries.get(key);
  if (!e) return;
  store.entries.delete(key);
  store.bytes -= e.bytes;
}

export function getCached(key: string): CachedRun | null {
  const e = store.entries.get(key);
  if (!e) return null;
  if (e.expiresAt <= Date.now()) { drop(key); return null; }
  // LRU: свежее использование — в конец Map.
  store.entries.delete(key);
  store.entries.set(key, e);
  return e;
}

function put(key: string, result: RunResult, ttlMs: number, computedFrom: number): void {
  const prev = store.entries.get(key);
  // Гонка «Обновить» и старого расчёта: не затираем более свежий результат старым.
  if (prev && prev.computedFrom > computedFrom && prev.expiresAt > Date.now()) return;
  const bytes = result.body.length * 2; // строка в V8 — до 2 байт на символ (кириллица)
  if (bytes > MAX_BYTES / 4) return; // один гигантский отчёт не вытесняет всё остальное
  drop(key);
  const now = Date.now();
  store.entries.set(key, { ...result, storedAt: now, expiresAt: now + ttlMs, computedFrom, bytes });
  store.bytes += bytes;
  for (const k of store.entries.keys()) {
    if (store.entries.size <= MAX_ENTRIES && store.bytes <= MAX_BYTES) break;
    drop(k); // Map итерируется в порядке вставки — первым уходит давно не нужный
  }
}

/** Идущий расчёт: ждущие получают тело или null (расчёт не дал кэшируемого ответа — считайте сами). */
export interface Flight {
  readonly promise: Promise<RunResult | null>;
  readonly startedAt: number;
  /** Успешный результат: в кэш на ttlMs и ждущим. */
  resolve(result: RunResult, ttlMs: number): void;
  /** Без результата (ошибка/не-200): ждущие считают сами. Повторный вызов — no-op. */
  abandon(): void;
}

/** Уже идущий расчёт по ключу (для склейки) или null. */
export function inflight(key: string): Promise<RunResult | null> | null {
  return store.inflight.get(key)?.promise ?? null;
}

/** Зарегистрировать свой расчёт по ключу. «Обновить» (fresh) заменяет чужой — новые ждущие склеиваются уже с ним. */
export function beginFlight(key: string): Flight {
  let settle!: (v: RunResult | null) => void;
  const promise = new Promise<RunResult | null>(r => { settle = r; });
  let done = false;
  const startedAt = Date.now();
  const finish = (result: RunResult | null) => {
    if (done) return;
    done = true;
    if (store.inflight.get(key) === flight) store.inflight.delete(key);
    settle(result);
  };
  const flight: Flight = {
    promise, startedAt,
    resolve(result, ttlMs) {
      if (done) return;
      put(key, result, ttlMs, startedAt);
      finish(result);
    },
    abandon() { finish(null); },
  };
  store.inflight.set(key, flight);
  return flight;
}

export function cacheStats(): { entries: number; mb: number; inflight: number } {
  return { entries: store.entries.size, mb: Math.round(store.bytes / 1024 / 102.4) / 10, inflight: store.inflight.size };
}

/** Для тестов. */
export function clearRunCache(): void {
  store.entries.clear();
  store.bytes = 0;
  store.inflight.clear();
}

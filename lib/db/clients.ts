import { Pool, type PoolConfig } from 'pg';
import fs from 'fs';
import path from 'path';
import { reportDbContext, type ReportDbContext } from './reportContext';

function makeYcSslConfig() {
  const caPath = process.env.YC_PG_SSL_CA_PATH;
  if (!caPath) return { rejectUnauthorized: false };
  // turbopackIgnore: путь из env — без пометки Next 16.3 трассирует весь проект
  // в .next/standalone (#8256).
  const resolved = path.isAbsolute(caPath) ? caPath : path.join(/*turbopackIgnore: true*/ process.cwd(), caPath);
  try {
    return { ca: fs.readFileSync(resolved).toString(), rejectUnauthorized: true };
  } catch {
    return { rejectUnauthorized: false };
  }
}

// Poolers (YC odyssey, Supabase Supavisor) terminate idle server connections with a
// FATAL message. node-pg surfaces that as an 'error' event on the idle client; without a
// listener it bubbles to an unhandled error and crashes the process. Swallow it — the Pool
// already evicts the dead client and opens a fresh one on the next query.
function attachIdleErrorHandler(pool: Pool): Pool {
  pool.on('error', (err) => {
    console.warn('[db] idle pool connection error (ignored):', err.message);
  });
  return pool;
}

// search_path ставится явно на каждом новом соединении — и у sa-пула, и у YC-пулов.
// С 03.11 system и sa живут в одной БД monolitika под одним пользователем, а в public и
// sa есть одноимённые таблицы (deals/stages/funnels — старые копии analytics;
// departments/org_resolved_hierarchy/user_departments — живые system). Путь каждого пула
// должен быть явным. onConnect пул дожидается до выдачи клиента (SET на событии
// 'connect' гонится с первым запросом), а при ошибке соединение отбрасывается, а не
// отдаётся с чужим путём. Стартовый параметр options не годится: Odyssey берёт значение
// целиком в кавычки, и 'sa,public' становится одной схемой (проверено 03.11).
function setSearchPath(searchPath: string): PoolConfig['onConnect'] {
  return async (client) => {
    await client.query(`SET search_path TO ${searchPath}`);
  };
}

// 'disable' | 'require' (без проверки CA) | 'yc' (с CA из YC_PG_SSL_CA_PATH).
function sslFromMode(mode: string | undefined, fallback: string): PoolConfig['ssl'] {
  const m = (mode ?? fallback).toLowerCase();
  return m === 'yc' ? makeYcSslConfig() : m === 'require' ? { rejectUnauthorized: false } : false;
}

// Размер пула из env: пул тенанта Supavisor (session-mode) всего 15 соединений на всё
// приложение, поэтому по умолчанию 8 на каждый из пулов (#8968).
function poolMax(envName: string, fallback = 8): number {
  const n = Number(process.env[envName]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

// Пулы живут в globalThis: отдельные чанки Next и HMR иначе импортируют модуль заново
// и плодят дубли пулов (#8968). YC-пулы — по имени БД.
declare global {
  // eslint-disable-next-line no-var
  var __analsteroidSaPool: Pool | undefined;
  // eslint-disable-next-line no-var
  var __analsteroidYcPool: Map<string, Pool> | undefined;
  // eslint-disable-next-line no-var
  var __analsteroidReportsPool: Pool | undefined;
}

// Хотфикс (инцидент YC 08.10): system/analytics можно увести на локальный Postgres
// через SYS_PG_*; без них — прежние YC-значения. SYS_PG_SSL: 'disable' (по умолчанию
// для SYS_PG_HOST) | 'require' (без проверки CA) | 'yc' (как у YC, с CA из YC_PG_SSL_CA_PATH).
function ycConnection(): Pick<PoolConfig, 'host' | 'port' | 'user' | 'password' | 'ssl'> {
  const env = process.env;
  if (env.SYS_PG_HOST) {
    return {
      host: env.SYS_PG_HOST,
      port: Number(env.SYS_PG_PORT ?? 5432),
      user: env.SYS_PG_USER ?? env.YC_PG_USER,
      password: env.SYS_PG_PASSWORD ?? env.YC_PG_PASSWORD,
      ssl: sslFromMode(env.SYS_PG_SSL, 'disable'),
    };
  }
  return {
    host: env.YC_PG_HOST!,
    port: Number(env.YC_PG_PORT ?? 6432),
    user: env.YC_PG_USER!,
    password: env.YC_PG_PASSWORD!,
    ssl: makeYcSslConfig(),
  };
}

function makeYcPool(database: string): Pool {
  const cache = (globalThis.__analsteroidYcPool ??= new Map<string, Pool>());
  const cached = cache.get(database);
  if (cached) return cached;
  const config: PoolConfig = {
    ...ycConnection(),
    database,
    onConnect: setSearchPath('public'),
    max: poolMax('YC_PG_POOL_MAX'),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  };
  const pool = attachIdleErrorHandler(new Pool(config));
  cache.set(database, pool);
  return pool;
}

// Подключение к БД со схемой `sa`. До 03.11 — Supabase Миши (БД postgres, без SSL); теперь —
// БД monolitika в YC: SA_PG_DB=monolitika, SA_PG_SSL=yc. Общее для пула и LISTEN-клиента
// телевизоров (lib/tv/notifier.ts): своя копия конфига там не переехала 03.11 и уронила прод 05.11.
export function saConnectionConfig(): Pick<PoolConfig, 'host' | 'port' | 'user' | 'password' | 'database' | 'ssl'> {
  return {
    host:     process.env.SA_PG_HOST ?? '127.0.0.1',
    port:     Number(process.env.SA_PG_PORT ?? 5432),
    user:     process.env.SA_PG_USER!,
    password: process.env.SA_PG_PASSWORD!,
    database: process.env.SA_PG_DB ?? 'postgres',
    ssl:      sslFromMode(process.env.SA_PG_SSL, 'disable'),
  };
}

// Неквалифицированные deals/stages/funnels/… должны резолвиться в sa (как search_path
// роли junior_user в Supabase).
function makeSaPool(): Pool {
  if (globalThis.__analsteroidSaPool) return globalThis.__analsteroidSaPool;
  return (globalThis.__analsteroidSaPool = attachIdleErrorHandler(new Pool({
    ...saConnectionConfig(),
    onConnect: setSearchPath('sa, public'),
    max: poolMax('SA_PG_POOL_MAX'),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  })));
}

// Внутри расчёта отчёта (reportDbContext, задача 08.12) — пул, у которого query идёт через
// ограничитель запуска и меряет ожидание соединения. Семантика pool.query сохранена:
// соединение берётся на один запрос и возвращается; при ошибке SQL — выбрасывается
// (release(err)), ровно как делает pg-pool. Callback-вызовы и всё прочее — как есть.
function limitedPool(pool: Pool, ctx: ReportDbContext): Pool {
  const query = (...args: unknown[]) => {
    if (typeof args[args.length - 1] === 'function') return (pool.query as (...a: unknown[]) => unknown)(...args);
    return ctx.limit(async () => {
      const t = Date.now();
      const client = await pool.connect();
      ctx.stats.poolWaitMs += Date.now() - t;
      try {
        const res = await (client.query as (...a: unknown[]) => Promise<unknown>)(...args);
        client.release();
        return res;
      } catch (e) {
        client.release(e instanceof Error ? e : new Error(String(e)));
        throw e;
      }
    });
  };
  return new Proxy(pool, {
    get(target, prop) {
      if (prop === 'query') return query;
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}


// Пул отчётов (задача 08.12): та же БД и роль, что у SA-пула, но свои соединения. До него
// интерактивные отчёты стояли в одной очереди с фоновыми снимками канбанов (big-deals каждые
// 60 с, customer-snapshot, roan-sync…), и после рестартов ловили «timeout exceeded when trying
// to connect».
// ВКЛЮЧАЕТСЯ ТОЛЬКО ЯВНО: REPORTS_PG_POOL_MAX=N (> 0). Все пулы приложения ходят под одной ролью
// с лимитом 50 соединений (rolconnlimit JanCloude, проверено 08.12): YC 20 + SA 20 + отчёты 12 = 52
// уже за лимитом. Включать вместе с уменьшением SA_PG_POOL_MAX (например, SA 14 + отчёты 12).
// Без переменной (или 0) отчёты берут соединения из общего SA-пула, как раньше.
// Только при SA-подключении: YC-фолбэк analyticsDb и так отдельный пул.
function reportsPool(): Pool | null {
  if (!process.env.SA_PG_USER) return null;
  if (globalThis.__analsteroidReportsPool) return globalThis.__analsteroidReportsPool;
  const max = Number(process.env.REPORTS_PG_POOL_MAX);
  if (!Number.isInteger(max) || max <= 0) return null;
  return (globalThis.__analsteroidReportsPool = attachIdleErrorHandler(new Pool({
    ...saConnectionConfig(),
    onConnect: setSearchPath('sa, public'),
    max,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  })));
}

let _analytics: Pool | null = null;
let _ycAnalytics: Pool | null = null;
let _system: Pool | null = null;

// Misha's SA DB: deals, deal_events, funnels, stages, product_groups, head_groups
export function analyticsDb(): Pool {
  if (!_analytics) {
    _analytics = process.env.SA_PG_USER
      ? makeSaPool()
      : makeYcPool(process.env.YC_ANALYTICS_DB ?? 'analytics');
  }
  const ctx = reportDbContext.getStore();
  if (!ctx) return _analytics;
  return limitedPool(reportsPool() ?? _analytics, ctx);
}

// Yandex analytics DB: employees, sales_plans, metrics, report_configs, etc.
export function ycAnalyticsDb(): Pool {
  if (!_ycAnalytics) _ycAnalytics = makeYcPool(process.env.YC_ANALYTICS_DB ?? 'analytics');
  return _ycAnalytics;
}

export function systemDb(): Pool {
  if (!_system) _system = makeYcPool(process.env.YC_SYSTEM_DB ?? 'system');
  return _system;
}

// База Диспетчера (схема sd — зеркало 1С) живёт в том же MLT Supabase, что и
// sa: роль SA_PG_USER имеет на sd USAGE+SELECT. Отдельный пул не нужен — это тот
// же Postgres; раздел «Реализация» (задача #8034) читает sd только SELECT'ами.
// Без SA-подключения (YC-фолбэк analyticsDb) схемы sd нет — честная ошибка.
export function sdDb(): Pool {
  if (!process.env.SA_PG_USER) throw new Error('sd недоступна: не задано подключение SA_PG_* (MLT Supabase)');
  return analyticsDb();
}

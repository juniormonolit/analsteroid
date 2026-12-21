// Общий лимитер фоновых вызовов REST Битрикса (вебхук портала) — один на процесс.
//
// Зачем: фоновые потребители (синк «Моих задач», события задач, сверки) делят с канбанами, Задачником и «Большим братом»
// один лимит портала (≈2 запроса/с на вебхук, «дырявое ведро»). Лимитер:
//  • выдаёт фоновым потребителям не больше одного запроса в MIN_GAP_MS (restSlot) — интерактивные вызовы им не мешают;
//  • ловит QUERY_LIMIT_EXCEEDED от ЛЮБОГО вызова bx() (lib/bitrix/notify.ts зовёт noteQueryLimit) и ставит фоновых на
//    паузу с нарастающим backoff: 5 с → 10 → 20 … до 5 мин; спокойная минута без превышений — уровень сбрасывается.
// Интерактивные вызовы (окно задачи, действия) лимитер не задерживает — только фоновые, которые сами зовут restSlot().
// Чужой фоновый код может подключиться одной строкой: `await restSlot()` перед вызовом bx().

const MIN_GAP_MS = 1000;
const BASE_BACKOFF_MS = 5_000;
const MAX_BACKOFF_MS = 5 * 60_000;
const CALM_RESET_MS = 60_000;

interface State { nextAt: number; pausedUntil: number; level: number; lastLimitAt: number; chain: Promise<void> }
const g = globalThis as unknown as { __bxRestLimiter?: State };
const st: State = (g.__bxRestLimiter ??= { nextAt: 0, pausedUntil: 0, level: 0, lastLimitAt: 0, chain: Promise.resolve() });

/** Пауза backoff для уровня (1 — первое превышение). Чистая — для тестов. */
export function backoffMs(level: number): number {
  return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.max(0, level - 1));
}

/** Битрикс ответил QUERY_LIMIT_EXCEEDED — фоновым пауза. */
export function noteQueryLimit(now = Date.now()): void {
  if (now - st.lastLimitAt > CALM_RESET_MS + backoffMs(st.level)) st.level = 0;
  st.level = Math.min(st.level + 1, 10);
  st.lastLimitAt = now;
  st.pausedUntil = Math.max(st.pausedUntil, now + backoffMs(st.level));
  console.warn(`[bx-limiter] QUERY_LIMIT_EXCEEDED — фоновые вызовы на паузе ${Math.round(backoffMs(st.level) / 1000)} с (уровень ${st.level})`);
}

/** До какого времени фоновые вызовы на паузе (0 — паузы нет). */
export function restPausedUntil(now = Date.now()): number {
  return st.pausedUntil > now ? st.pausedUntil : 0;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Дождаться права на один фоновый вызов REST (очередь FIFO внутри процесса). */
export function restSlot(): Promise<void> {
  const mine = st.chain.then(async () => {
    for (;;) {
      const now = Date.now();
      const wait = Math.max(st.nextAt - now, st.pausedUntil - now);
      if (wait <= 0) break;
      await sleep(Math.min(wait, 30_000));
    }
    st.nextAt = Date.now() + MIN_GAP_MS;
  });
  st.chain = mine.catch(() => {});
  return mine;
}

/** Ошибка — превышение лимита (текст bx() или код из result_error batch). */
export function isQueryLimit(e: unknown): boolean {
  const s = e instanceof Error ? e.message : typeof e === 'string' ? e : JSON.stringify(e ?? '');
  return s.includes('QUERY_LIMIT_EXCEEDED');
}

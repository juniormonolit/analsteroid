// Защита от повтора ответа (у сервиса ответов её нет: каждый POST /api/logisti добавляет строки; комментарии и дело
// в Битриксе тоже задвоятся). Два ключа на задачу:
//   • lock  — пока идёт отправка (SET NX, 3 мин): второй клик / вторая вкладка получают 409 «уже отправляется»;
//   • last  — время последнего ответа из Монолитики (TTL = окно повтора): повтор внутри окна — только с force.
// Redis недоступен — то же в памяти процесса (прод — один процесс под systemd).
import { redisReady } from '@/lib/cache/redis';

const LOCK_MS = 180_000;
const lockKey = (t: number) => `logist:answer:lock:${t}`;
const lastKey = (t: number) => `logist:answer:last:${t}`;

const memLock = new Map<number, number>();
const memLast = new Map<number, { at: string; until: number }>();

export async function acquireAnswerLock(taskId: number): Promise<(() => Promise<void>) | null> {
  const r = await redisReady().catch(() => null);
  if (r) {
    const token = `${process.pid}:${Date.now()}:${Math.random()}`;
    const ok = await r.set(lockKey(taskId), token, 'PX', LOCK_MS, 'NX').catch(() => null);
    if (ok !== 'OK') return null;
    return async () => {
      // снять только свой замок
      const cur = await r.get(lockKey(taskId)).catch(() => null);
      if (cur === token) await r.del(lockKey(taskId)).catch(() => {});
    };
  }
  const until = memLock.get(taskId);
  if (until && until > Date.now()) return null;
  memLock.set(taskId, Date.now() + LOCK_MS);
  return async () => { memLock.delete(taskId); };
}

export async function lastAnswerAt(taskId: number): Promise<string | null> {
  const r = await redisReady().catch(() => null);
  if (r) return (await r.get(lastKey(taskId)).catch(() => null)) || null;
  const m = memLast.get(taskId);
  return m && m.until > Date.now() ? m.at : null;
}

export async function markAnswered(taskId: number, windowSec: number, at = new Date().toISOString()): Promise<void> {
  if (windowSec <= 0) return;
  const r = await redisReady().catch(() => null);
  if (r) { await r.set(lastKey(taskId), at, 'EX', windowSec).catch(() => {}); return; }
  memLast.set(taskId, { at, until: Date.now() + windowSec * 1000 });
}

// Redis в памяти для assert-скриптов (STUB_REDIS=1). Только get/set/del — что нужно lib/bitrix/userTokens.ts.
const g = globalThis as unknown as { __redis?: Map<string, string> };
export const memory = (g.__redis ??= new Map<string, string>());
const fake = {
  async get(k: string) { return memory.get(k) ?? null; },
  async set(k: string, v: string) { memory.set(k, v); return 'OK'; },
  async del(k: string) { return memory.delete(k) ? 1 : 0; },
};
export async function redisReady() { return fake; }
export function getRedis() { return fake; }
// Кэш отчётов в тестах не нужен: считаем каждый раз.
export const cached = async <T>(_key: string, _ttl: number, load: () => Promise<T>) => load();
export const reportTtl = () => 1;

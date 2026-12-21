// Хэши номеров стоп-листа для мест, где Монолитика связывает данные по телефону («бан на уровне Монолитики», 21.12):
// номер посредника не должен приклеивать звонки/кейсы к случайному клиенту. Только system DB, без Битрикса.
// Недоступна таблица (миграции 338 нет) или БД — пустое множество: поведение как до стоп-листа.
import { systemDb } from '@/lib/db/clients';

let cache: { at: number; hashes: Set<string> } | null = null;
const TTL_MS = 60_000;

export async function loadStoplistHashes(): Promise<Set<string>> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.hashes;
  try {
    const r = await systemDb().query<{ phone_hash: string }>(`SELECT phone_hash FROM crm_phone_stoplist WHERE enabled`);
    cache = { at: Date.now(), hashes: new Set(r.rows.map(x => x.phone_hash)) };
    return cache.hashes;
  } catch {
    return new Set();
  }
}

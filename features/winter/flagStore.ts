// Флаг админа зимнего оформления feature_flags.winter_decor — чтение с кэшем и запись.
// Только сервер (app/api/winter, app/api/winter/flag). Три состояния:
//   true  — включено у всех, даже вне окна дат;
//   false — выключено у всех (гасит всё);
//   null  — строки нет → авто по датам 1.12–15.01.
import 'server-only';
import { systemDb } from '@/lib/db/clients';
import { WINTER_FLAG_KEY } from './season';

let cache: { at: number; value: boolean | null } | null = null;
const TTL_MS = 60_000;

export async function readWinterFlag(): Promise<boolean | null> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
  let value: boolean | null = null;
  try {
    // Флаг — не повод держать страницу: недоступная БД не должна тормозить снег.
    const res = await Promise.race([
      systemDb().query<{ enabled: boolean }>(`SELECT enabled FROM feature_flags WHERE key = $1`, [WINTER_FLAG_KEY]),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), 3_000)),
    ]);
    value = res.rows[0] ? res.rows[0].enabled === true : null;
  } catch {
    /* БД недоступна или таблицы нет — авто по датам */
  }
  cache = { at: Date.now(), value };
  return value;
}

/** null — удалить строку (вернуть авто по датам). */
export async function writeWinterFlag(value: boolean | null, by: string): Promise<void> {
  if (value === null) {
    await systemDb().query(`DELETE FROM feature_flags WHERE key = $1`, [WINTER_FLAG_KEY]);
  } else {
    await systemDb().query(
      `INSERT INTO feature_flags (key, enabled, updated_at, updated_by) VALUES ($1,$2,now(),$3)
       ON CONFLICT (key) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now(), updated_by = EXCLUDED.updated_by`,
      [WINTER_FLAG_KEY, value, by],
    );
  }
  cache = null;
}

// Серверная половина режима «только чтение» (lib/auth/readOnly.ts): по токену cookie — read-only ли сессия.
// Зовётся из proxy.ts ТОЛЬКО на мутирующих /api-запросах вне белого списка, то есть не на каждом запросе.
// Кэш в памяти на 30 с: смена роли доезжает за полминуты, а пачка правок (канбан, задачник) не бьёт по БД
// каждым кликом. Ошибка БД — не read-only (fail-open): иначе сбой пула заблокировал бы правки всем; сам роут
// всё равно проверяет сессию и права, а смотрителю без прав действий роуты отказывают и сами.
import { systemDb } from '@/lib/db/clients';
import { READ_ONLY_PERM } from './readOnly';

const TTL_MS = 30_000;
const MAX = 5000;
const cache = new Map<string, { ro: boolean; at: number }>();

export async function isReadOnlyToken(token: string): Promise<boolean> {
  const now = Date.now();
  const hit = cache.get(token);
  if (hit && now - hit.at < TTL_MS) return hit.ro;
  let ro = false;
  try {
    const res = await systemDb().query<{ ro: boolean }>(
      `SELECT (NOT u.is_superadmin
               AND $2 = ANY(COALESCE(r.permissions, '{}') || COALESCE(u.section_overrides, '{}'))) AS ro
         FROM user_sessions s
         JOIN users u ON u.id = s.user_id
         LEFT JOIN roles r ON r.id = u.role_id
        WHERE s.token = $1 AND u.is_active = true AND s.expires_at > now()`,
      [token, READ_ONLY_PERM],
    );
    ro = res.rows[0]?.ro === true;
  } catch (e) {
    console.warn('[readOnly] lookup failed, fail-open:', (e as Error).message);
    return false;
  }
  if (cache.size >= MAX) cache.clear();
  cache.set(token, { ro, at: now });
  return ro;
}

/** Для тестов. */
export function clearReadOnlyCache(): void {
  cache.clear();
}

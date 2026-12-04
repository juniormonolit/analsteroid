// REST Битрикса для задач-запросов логистам. v1 — через движок больших (bxBatch/read/writeOnce), здесь — REST v3
// (результаты задачи: tasks.task.result.*). Проверено пробой 04.12 на тестовой задаче 184564 (WORKLOG):
//   • вебхук: тот же адрес с /rest/api/ вместо /rest/ (…/rest/api/{user}/{token}/{method});
//   • OAuth: {portal}/rest/api/{method} c auth в теле;
//   • ответ { result: {...} } или { error: { code, message, validation? } };
//   • tasks.task.result.addfromchatmessage НЕ идемпотентен (повтор = второй результат) → без автоповторов.
import { bitrixPortalOrigin } from '@/lib/bitrix/appAuth';
import { userAccessToken, callAsUserDetailed, UserCallUnsure } from '@/lib/bitrix/userTokens';
import { taskWebhook } from '@/features/repeat-kanban/engine/createDeal';
import { redisReady } from '@/lib/cache/redis';

export { UserCallUnsure };

export class V3Error extends Error {
  constructor(message: string, public code: string) { super(message); }
}

type V3Body<T> = { result?: T; error?: { code?: string; message?: string } | string; error_description?: string };

async function v3post<T>(url: string, body: Record<string, unknown>, unsureLabel: string): Promise<{ ok: true; result: T } | { ok: false; code: string; message: string }> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000), cache: 'no-store',
    });
  } catch (e) {
    throw new UserCallUnsure(`${unsureLabel}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const j = await res.json().catch(() => null) as V3Body<T> | null;
  if (!j) return { ok: false, code: `HTTP ${res.status}`, message: 'пустой ответ' };
  if (j.error) {
    const code = typeof j.error === 'string' ? j.error : String(j.error.code ?? 'ERROR');
    const message = typeof j.error === 'string' ? String(j.error_description ?? '') : String(j.error.message ?? '');
    return { ok: false, code, message: message.slice(0, 300) };
  }
  if (j.result === undefined || j.result === null) return { ok: false, code: `HTTP ${res.status}`, message: 'нет result' };
  return { ok: true, result: j.result };
}

/** v3 вебхуком (владелец вебхука — админ портала). Только чтение/пробы — ответ логиста вебхуком НЕ пишем. */
export async function v3Webhook<T>(method: string, params: Record<string, unknown>): Promise<T> {
  const base = taskWebhook().replace(/\/rest\//, '/rest/api/');
  const r = await v3post<T>(`${base}/${method}`, params, `Битрикс ${method}`);
  if (!r.ok) throw new V3Error(`Битрикс ${method}: ${r.code} ${r.message}`.trim(), r.code);
  return r.result;
}

export type UserV3Outcome<T> = { ok: true; result: T } | { ok: false; reason: 'no_token' | 'no_portal' | 'bitrix'; error?: string; description?: string };

/** v3 от имени сотрудника (его OAuth-токен приложения). Сеть/таймаут — UserCallUnsure (запрос мог пройти). */
export async function v3AsUser<T>(bitrixUserId: string | null, method: string, params: Record<string, unknown>, retried = false): Promise<UserV3Outcome<T>> {
  const origin = bitrixPortalOrigin();
  if (!origin) return { ok: false, reason: 'no_portal' };
  const token = await userAccessToken(bitrixUserId);
  if (!token) return { ok: false, reason: 'no_token' };
  const r = await v3post<T>(`${origin}/rest/api/${method}`, { ...params, auth: token }, `Битрикс ${method} от имени ${bitrixUserId}`);
  if (r.ok) return r;
  if (/expired_token|invalid_token/i.test(r.code) && !retried) {
    const redis = await redisReady().catch(() => null);
    await redis?.del(`bxuser:access:${bitrixUserId}`).catch(() => {});
    return v3AsUser<T>(bitrixUserId, method, params, true);
  }
  console.warn(`[logist-v2] ${method} от имени ${bitrixUserId} не вышел: ${r.code}`);
  return { ok: false, reason: 'bitrix', error: r.code, description: r.message };
}

/** v1 от имени сотрудника — с причиной отказа. */
export const v1AsUser = callAsUserDetailed;

/** Есть ли у сотрудника действующий токен (продлевает refresh-токеном, если можно). */
export async function hasUserToken(bitrixUserId: string | null): Promise<boolean> {
  return !!(await userAccessToken(bitrixUserId).catch(() => null));
}

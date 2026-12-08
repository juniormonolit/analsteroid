import { redisReady } from '@/lib/cache/redis';
import { bitrixPortalOrigin } from './appAuth';
import { bxApp } from './appToken';
import { portalAppUrl, safeAppTarget } from './appTarget';

// Ссылка «в приложение Битрикса с целевой страницей» (задача 08.12: менеджеры не могли открыть тест из
// задачи Битрикса — прямая ссылка monolitika…/profile/tests/<id> в браузере без сессии уводила на /login,
// а пароля у менеджеров нет: аккаунт им заводит только вход из локального приложения).
//
// Механика. Портал открывает локальное приложение по адресу `<портал>/marketplace/app/<ID>/`; параметры
// `?params[ключ]=значение` он передаёт обработчику приложения (у нас — POST /api/bitrix/app) в
// PLACEMENT_OPTIONS как JSON (так же, как BX24.openApplication). Обработчик опознаёт сотрудника по AUTH_ID,
// заводит сессию и ведёт на `to` — но только если `to` проходит белый список ниже (не открытый редирект).
//
// ID приложения на портале: явный BITRIX_APP_ID, иначе запомненный сам — при любом входе из приложения
// обработчик спрашивает app.info токеном сотрудника и кладёт ID в Redis (без срока). Пока ID неизвестен,
// ссылка ведёт на /api/bitrix/open — тот достраивает адрес в момент клика или отдаёт честную подсказку.

export { safeAppTarget, portalAppUrl };

const APP_ID_KEY = 'bxapp:app-id';
const okId = (v: unknown): string | null => (typeof v === 'string' || typeof v === 'number') && /^\d{1,9}$/.test(String(v)) ? String(v) : null;

/** ID локального приложения на портале: env → запомненный. null — ещё не знаем. */
export async function bitrixAppId(): Promise<string | null> {
  const env = okId(process.env.BITRIX_APP_ID?.trim());
  if (env) return env;
  const r = await redisReady();
  if (!r) return null;
  return okId(await r.get(APP_ID_KEY).catch(() => null));
}

/** Запомнить ID приложения (зовётся из обработчика входа). Тихо: сбой не мешает входу. */
export async function learnBitrixAppId(authId: string): Promise<void> {
  if (okId(process.env.BITRIX_APP_ID?.trim())) return;
  const r = await redisReady();
  if (!r) return;
  try {
    if (await r.get(APP_ID_KEY)) return;
    const info = await bxApp<{ ID?: unknown }>(authId, 'app.info');
    const id = info.ok ? okId(info.result?.ID) : null;
    if (id) await r.set(APP_ID_KEY, id);
  } catch { /* не узнали — узнаем при следующем входе */ }
}

/** Ссылка для задачи/сообщения Битрикса: прямо в приложение на портале, а пока ID неизвестен — через /api/bitrix/open. */
export async function bitrixAppLink(target: string, appBase: string): Promise<string> {
  const direct = portalAppUrl(bitrixPortalOrigin(), await bitrixAppId(), target);
  if (direct) return direct;
  const to = safeAppTarget(target);
  return to ? `${appBase}/api/bitrix/open?${new URLSearchParams({ to })}` : `${appBase}/api/bitrix/open`;
}

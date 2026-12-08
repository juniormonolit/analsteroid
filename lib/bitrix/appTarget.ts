// Белый список целевых страниц входа из приложения Битрикса и адрес приложения на портале (08.12).
// Чистые функции без зависимостей — отдельно от lib/bitrix/appLink.ts, чтобы тестироваться без Redis
// (scripts/assert-bx-app-target.ts).

/** Куда разрешено вести после входа из Битрикса. Только относительные пути этого сайта, без query/hash. */
const ALLOWED: RegExp[] = [
  /^\/profile\/tests$/,
  /^\/profile\/tests\/[A-Za-z0-9_-]{1,64}$/,
];

/** Целевой путь из недоверенного ввода (PLACEMENT_OPTIONS, ?to=, ?next=) → путь из белого списка или null. */
export function safeAppTarget(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 200) return null;
  // Никаких схем, «//host», обратных слэшей, %-кодировок и управляющих символов — сравниваем как есть.
  if (!raw.startsWith('/') || raw.startsWith('//') || /[\\%\s?#]/.test(raw)) return null;
  return ALLOWED.some(re => re.test(raw)) ? raw : null;
}

/** Адрес приложения на портале; target не из белого списка (или null) — просто приложение (кабинет).
 *  null — нет портала или ID приложения. */
export function portalAppUrl(portal: string | null, appId: string | null, target: string | null): string | null {
  if (!portal || !appId) return null;
  const to = safeAppTarget(target);
  const base = `${portal}/marketplace/app/${appId}/`;
  return to ? `${base}?${new URLSearchParams({ 'params[to]': to })}` : base;
}


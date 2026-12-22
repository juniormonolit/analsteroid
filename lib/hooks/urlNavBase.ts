// «От какого адреса считать правку» для useUrlState (22.12, жалоба: «когда меняешь даты, слетают остальные фильтры»).
// Раньше базой был снимок searchParams из замыкания сеттера. Два способа потерять чужой фильтр:
//  1. сеттер попал в useCallback(…, []) — снимок навсегда от первого рендера (так было у периода в отчётах);
//  2. предыдущая навигация ещё в пути (страница с серверным рендером, напр. /marketing/*) — адрес и снимок прежние.
// Теперь база — живой адрес, а пока навигация в пути — её цель. Чистая логика, тест scripts/assert-url-nav-base.ts.

interface InFlight { pathname: string; seen: Set<string>; target: string; at: number }
let inFlight: InFlight | null = null;

/** Навигация не дошла за это время — считаем, что её отменили. */
const TTL_MS = 15_000;
const norm = (search: string) => new URLSearchParams(search).toString();

/** Query, поверх которого накладывать правку. fallback — если адрес уже на другой странице. */
export function navBase(pathname: string, loc: { pathname: string; search: string }, fallback: string, now = Date.now()): string {
  if (loc.pathname !== pathname) { inFlight = null; return norm(fallback); }
  const cur = norm(loc.search);
  if (inFlight && (inFlight.pathname !== pathname || now - inFlight.at > TTL_MS || cur === inFlight.target || !inFlight.seen.has(cur))) inFlight = null;
  return inFlight ? inFlight.target : cur;
}

/** Отправили навигацию на target. Звать сразу после navBase (тот уже убрал устаревшее). */
export function navStarted(pathname: string, loc: { pathname: string; search: string }, target: string, now = Date.now()) {
  if (loc.pathname !== pathname) return;
  const cur = norm(loc.search), t = norm(target);
  const seen = inFlight ? new Set([...inFlight.seen, inFlight.target, cur]) : new Set([cur]);
  inFlight = t === cur && !inFlight ? null : { pathname, seen, target: t, at: now };
}

/** Страница перерисовалась с этим адресом: дошли до цели — дальше верим только адресу («назад» вернёт прежний). */
export function navSettled(search: string) {
  if (inFlight && norm(search) === inFlight.target) inFlight = null;
}

/** «Назад/вперёд» в браузере отменяет то, что было в пути. */
export function navCancelled() { inFlight = null; }

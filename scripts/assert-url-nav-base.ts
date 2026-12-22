import assert from 'node:assert/strict';
import { navBase, navCancelled, navSettled, navStarted } from '../lib/hooks/urlNavBase';
const P = '/marketing/x';
const loc = (search: string, pathname = P) => ({ pathname, search });
/** Правка одного ключа, как scheduleFlush. */
const edit = (l: { pathname: string; search: string }, k: string, v: string, fallback = '', now = 0) => {
  const p = new URLSearchParams(navBase(P, l, fallback, now)); p.set(k, v); navStarted(P, l, p.toString(), now); return p.toString();
};
// 1. Снимок из первого рендера пустой, в адресе уже есть фильтр — он остаётся (сам баг).
assert.equal(edit(loc('?grouping=team&dealScope=primary'), 'period', 'P1', ''), 'grouping=team&dealScope=primary&period=P1');
navCancelled();
// 2. Быстрые правки, пока навигация в пути: адрес ещё прежний.
assert.equal(edit(loc(''), 'a', '1'), 'a=1');
assert.equal(edit(loc(''), 'b', '2'), 'a=1&b=2');
assert.equal(edit(loc('?a=1'), 'c', '3'), 'a=1&b=2&c=3', 'дошла только первая навигация');
// 3. Дошли до цели, потом «назад» — старая цель не всплывает.
navSettled('a=1&b=2&c=3');
assert.equal(edit(loc(''), 'd', '4'), 'd=4');
navCancelled();
// 4. «Назад» во время навигации; отменённая навигация (TTL); посторонний адрес.
edit(loc(''), 'a', '1'); navCancelled(); assert.equal(edit(loc(''), 'b', '2'), 'b=2'); navCancelled();
edit(loc(''), 'a', '1', '', 0); assert.equal(edit(loc(''), 'b', '2', '', 60_000), 'b=2'); navCancelled();
edit(loc(''), 'a', '1'); assert.equal(edit(loc('?z=9'), 'b', '2'), 'z=9&b=2'); navCancelled();
// 5. Адрес уже на другой странице — запасная база.
assert.equal(edit(loc('?q=1', '/other'), 'b', '2', 'a=1'), 'a=1&b=2');
console.log('url nav base: ok');

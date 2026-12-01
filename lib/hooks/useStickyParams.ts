'use client';
import { useCallback, useEffect, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';

/**
 * «Липкие» фильтры раздела (правка владельца 01.12): выбрал РОПа «Новиков» на одной вкладке
 * раздела — он остаётся на всех вкладках этого раздела, пока его не сбросят.
 *
 * URL остаётся источником правды (контракт `useUrlState`): хук ничего не подставляет в адрес
 * сам — он только достраивает ссылки вкладок. Клик по вкладке открывает адрес, в котором фильтр
 * уже стоит (`/big-brother/people?rop=1988`), — такую ссылку можно переслать.
 *
 * Откуда значение для ссылки:
 * 1. из текущего URL — если параметр есть на этой странице;
 * 2. иначе из памяти раздела (sessionStorage, на вкладку браузера) — значение запоминается,
 *    когда оно было в адресе любой страницы раздела. Так фильтр переживает переход через
 *    вкладку, которая сама его не использует.
 * Сброс фильтра на странице (параметр пропал из адреса той же страницы) стирает и память.
 */
const prevBySection = new Map<string, { path: string; params: URLSearchParams }>();

function readStash(section: string): Record<string, string> {
  try {
    const raw = sessionStorage.getItem(`sticky:${section}`);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch { return {}; }
}
function writeStash(section: string, v: Record<string, string>) {
  try { sessionStorage.setItem(`sticky:${section}`, JSON.stringify(v)); } catch { /* приватный режим — живём без памяти */ }
}

/** Возвращает функцию «ссылка вкладки → та же ссылка с фильтрами раздела». */
export function useStickyHref(section: string, keys: readonly string[]): (href: string) => string {
  const pathname = usePathname();
  const sp = useSearchParams();
  const spKey = sp.toString();
  const keysKey = keys.join(',');
  // Память читается только после монтирования — иначе расхождение гидрации.
  const [stash, setStash] = useState<Record<string, string>>({});

  useEffect(() => {
    const cur = new URLSearchParams(spKey);
    const next = readStash(section);
    const prev = prevBySection.get(section);
    for (const k of keysKey.split(',')) {
      const v = cur.get(k);
      if (v) next[k] = v;
      else if (prev && prev.path === pathname && prev.params.get(k)) delete next[k]; // сбросили на этой же странице
    }
    prevBySection.set(section, { path: pathname, params: cur });
    writeStash(section, next);
    setStash(next);
  }, [section, keysKey, pathname, spKey]);

  return useCallback((href: string) => {
    const [path, query = ''] = href.split('?');
    const out = new URLSearchParams(query);
    const cur = new URLSearchParams(spKey);
    for (const k of keysKey.split(',')) {
      if (out.has(k)) continue;
      const v = cur.get(k) || stash[k];
      if (v) out.set(k, v);
    }
    const q = out.toString();
    return q ? `${path}?${q}` : path;
  }, [spKey, keysKey, stash]);
}

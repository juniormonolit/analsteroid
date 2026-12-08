'use client';
// Открытая задача канбана — одно правило на большие, Задачник (и повторку в этапе 3) (ТЗ 08.12 «единый канбан», этап 1):
//  • useOpenTask — ?task=<id> в адресе (push: браузерное «Назад» — к прошлой задаче, ссылкой можно поделиться);
//    если после фильтра задачи на доске нет — держим её последний снимок, чтобы окно не схлопнулось;
//  • useTaskSeen — отметка «просмотрено» (POST …/seen) при открытии; возвращает прошлую отметку — по ней в ленте
//    разделитель «новое с прошлого раза».
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { stringParam, useUrlState } from '@/lib/hooks/useUrlState';

/** find — поиск по id в данных доски (обернуть в useCallback от данных). */
export function useOpenTask<T extends { id: number }>(find: (id: number) => T | null | undefined) {
  const [taskParam, setTaskParam] = useUrlState('task', { ...stringParam(''), mode: 'push' });
  const lastOpened = useRef<T | null>(null);
  const openTask = useMemo(() => {
    const id = Number(taskParam);
    if (!id) return null;
    const found = find(id);
    if (found) return found;
    return lastOpened.current?.id === id ? lastOpened.current : null;
  }, [find, taskParam]);
  useEffect(() => { if (openTask) lastOpened.current = openTask; }, [openTask]);
  const onOpen = useCallback((t: T) => { lastOpened.current = t; setTaskParam(String(t.id)); }, [setTaskParam]);
  const close = useCallback(() => setTaskParam(''), [setTaskParam]);
  return { taskParam, setTaskParam, openTask, onOpen, close };
}

/**
 * Отметить открытую задачу просмотренной — один раз на открытие (смена id), а не на каждое обновление снимка.
 * url — куда POST (null — не отправлять: демо); initial — что показать до ответа сервера (у больших — fresh.since
 * с доски); onMark — побочное действие при открытии (у больших — снять точку «новое» с карточки сразу).
 */
export function useTaskSeen<T extends { id: number }>(item: T | null, opts: {
  url: ((id: number) => string) | null;
  initial?: (item: T) => string | null;
  onMark?: (item: T) => void;
}): string | null {
  const [seen, setSeen] = useState<{ id: number; at: string | null } | null>(null);
  const markedFor = useRef<number | null>(null);
  const o = useRef(opts);
  o.current = opts;
  useEffect(() => {
    if (!item) { markedFor.current = null; return; }
    if (markedFor.current === item.id) return;
    markedFor.current = item.id;
    const it = item;
    const init = o.current.initial?.(it) ?? null;
    setSeen({ id: it.id, at: init });
    o.current.onMark?.(it);
    const url = o.current.url?.(it.id);
    if (!url) return;
    void fetch(url, { method: 'POST' })
      .then(r => r.json()).then((j: { prev?: string | null }) => { if (markedFor.current === it.id) setSeen({ id: it.id, at: j?.prev ?? init }); })
      .catch(() => {});
  }, [item]);
  return item && seen?.id === item.id ? seen.at : null;
}

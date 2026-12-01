'use client';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { type Theme, DEFAULT_THEME, THEME_ORDER, normalizeTheme } from '@/lib/theme';

export { type Theme, THEME_ORDER, THEME_LABEL, DEFAULT_THEME } from '@/lib/theme';

const STORAGE_KEY = 'theme';

// Две темы — «Светлая» и «Тёмная» (01.12, решение владельца; идентификаторы и
// маппинг старых значений — lib/theme.ts). До этого было пять: classic, стеклянные
// light/dark/mono и kulikov («Дизайн Куликова», ставшая «Светлой»).
// Механика: серверное состояние per-user (users.theme), общий queryKey ['theme'] — тот же
// паттерн, что useTableScale/useUiMode. Переключатель — в ЛК (ProfileSettingsPage).
//
// Анти-вспышка: инлайн-скрипт в app/layout.tsx применяет data-theme из зеркала
// localStorage.theme ДО первой отрисовки (страница логина в т.ч. — она не может
// дёрнуть /api/me/theme, т.к. неавторизована). Этот хук досинхронизирует зеркало с
// серверным значением ПОСЛЕ логина/загрузки (на случай другого устройства/сессии,
// где localStorage ещё пуст или устарел) и применяет его к <html> оптимистично при
// переключении в ЛК.
function applyTheme(theme: Theme) {
  if (typeof document === 'undefined') return;
  // data-theme ставится явно и для 'light' (светлые токены живут на голом :root,
  // атрибут им не нужен, но по нему удобно ориентироваться сезонному слою и отладке).
  document.documentElement.setAttribute('data-theme', theme);
  try { localStorage.setItem(STORAGE_KEY, theme); } catch { /* приватный режим и т.п. — не критично */ }
}

export function useTheme() {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const { data } = useQuery<{ theme: Theme }>({
    queryKey: ['theme'],
    queryFn: async () => {
      const res = await fetch('/api/me/theme');
      if (!res.ok) throw new Error('failed');
      const body = await res.json();
      return { theme: normalizeTheme(body?.theme) };
    },
    staleTime: 60_000,
  });

  const theme = data?.theme ?? DEFAULT_THEME;

  useEffect(() => {
    if (data?.theme) applyTheme(data.theme);
  }, [data?.theme]);

  async function setTheme(next: Theme) {
    qc.setQueryData(['theme'], { theme: next });
    applyTheme(next); // мгновенно — не ждём ответ сервера
    setError(null);
    // Статус ответа проверяем ОБЯЗАТЕЛЬНО. Живой инцидент 04.08: в БД лежало
    // CHECK (theme IN ('light','dark')) — миграция 145 на этот контур не накатилась,
    // PATCH падал 500, а пользователь видел лишь «мигнуло серым и откатилось»
    // (оптимистичный applyTheme красил, invalidate возвращал старое значение с
    // сервера, useEffect перекрашивал обратно). Молчаливый провал выглядит как баг
    // темы, а не как ошибка сохранения — поэтому теперь возвращаем текст ошибки в UI.
    let ok = false;
    try {
      const res = await fetch('/api/me/theme', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme: next }),
      });
      ok = res.ok;
      if (!ok) setError(`Не удалось сохранить тему (${res.status}). Оформление вернётся к прежнему.`);
    } catch {
      setError('Не удалось сохранить тему: нет связи с сервером.');
    }
    qc.invalidateQueries({ queryKey: ['theme'] });
    return ok;
  }

  function cycleTheme() {
    const next = THEME_ORDER[(THEME_ORDER.indexOf(theme) + 1) % THEME_ORDER.length];
    setTheme(next);
  }

  return { theme, setTheme, cycleTheme, error };
}

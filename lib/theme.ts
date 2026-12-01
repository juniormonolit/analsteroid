// Темы оформления — общий модуль для сервера (app/api/me/theme) и клиента
// (lib/hooks/useTheme.ts). Без 'use client': импортируется и там и там.
//
// С 01.12 (решение владельца) тем ДВЕ, обе на визуальном языке дизайна Куликова
// (monolit.shop): «Светлая» и «Тёмная». Удалены classic и стеклянные light/dark/mono.
//
// ИДЕНТИФИКАТОРЫ — 'light' и 'dark' (а не 'kulikov' + 'kulikov-dark'):
//   - так называются сами темы, и в data-theme, и в users.theme; имя автора дизайна в
//     идентификаторе устарело бы при следующем редизайне;
//   - оба значения УЖЕ разрешены CHECK users_theme_check (миграция 224), поэтому новый
//     код сохраняет выбор и до миграции 308 — порядок выкатки ни на что не влияет;
//   - старые значения складываются в новые без потерь смысла: стеклянные 'dark' и 'mono'
//     были тёмными → 'dark'; 'classic', стеклянная 'light' и 'kulikov' светлые → 'light';
//   - макет Куликова (00-stil.html) и SVG-маскот (components/mascot/monolitik.css) и так
//     называют тёмный режим data-theme="dark".
// Старые значения ещё могут прийти из БД (до миграции 308) и из зеркала localStorage на
// устройствах — normalizeTheme() молча их переводит. Тот же список старых тёмных значений
// продублирован в анти-вспышечном скрипте app/layout.tsx (там нельзя импортировать).

export type Theme = 'light' | 'dark';

export const THEME_ORDER: Theme[] = ['light', 'dark'];
export const THEME_LABEL: Record<Theme, string> = {
  light: 'Светлая тема',
  dark: 'Тёмная тема',
};
export const DEFAULT_THEME: Theme = 'light';

/** Любое сохранённое значение (в т.ч. старое или мусор) → одна из двух тем. */
export function normalizeTheme(raw: unknown): Theme {
  return raw === 'dark' || raw === 'mono' ? 'dark' : 'light';
}

export function isTheme(v: unknown): v is Theme {
  return v === 'light' || v === 'dark';
}

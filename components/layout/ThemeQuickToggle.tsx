'use client';
import { Moon, Sun } from 'lucide-react';
import { useTheme } from '@/lib/hooks/useTheme';

// Быстрый переключатель темы в строке пользователя внизу левого меню, перед «Выйти» (правка владельца 01.12):
// маленькая горизонтальная «таблетка» из двух иконок, отодвинута от «Выйти».
// БЕЗ .tap-target на кнопках: их 44px-зоны перекрывались, и клик по солнцу попадал в луну (баг 01.12).
// Активная — на светлой подложке, без текста и акцентной заливки.
// Тот же useTheme, что в ЛК (users.theme). Свёрнутое меню — одна иконка.
export function ThemeQuickToggle({ collapsed }: { collapsed: boolean }) {
  const { theme, setTheme } = useTheme();
  const dark = theme === 'dark';
  if (collapsed) {
    return (
        <button type="button" onClick={() => setTheme(dark ? 'light' : 'dark')}
          title={dark ? 'Светлая тема' : 'Тёмная тема'} aria-label={dark ? 'Включить светлую тему' : 'Включить тёмную тему'}
          className="inline-flex h-9 w-9 items-center justify-center rounded-full text-[var(--color-text-muted)] hover:text-[var(--color-sidebar-text)]">
          {dark ? <Sun size={15} strokeWidth={1.75} /> : <Moon size={15} strokeWidth={1.75} />}
        </button>
    );
  }
  const btn = (on: boolean) => `inline-flex h-7 w-8 items-center justify-center rounded-full transition-colors ${on
    ? 'bg-[var(--color-bg-surface)] text-[var(--color-sidebar-text)] shadow-[0_1px_2px_rgba(0,0,0,0.12)]'
    : 'text-[var(--color-text-muted)] hover:text-[var(--color-sidebar-text)]'}`;
  return (
      <div role="radiogroup" aria-label="Тема оформления" className="mr-4 inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[var(--color-bg-hover)] p-0.5">
        <button type="button" role="radio" aria-checked={!dark} aria-label="Светлая тема" title="Светлая тема" onClick={() => setTheme('light')} className={btn(!dark)}>
          <Sun size={14} strokeWidth={1.75} aria-hidden />
        </button>
        <button type="button" role="radio" aria-checked={dark} aria-label="Тёмная тема" title="Тёмная тема" onClick={() => setTheme('dark')} className={btn(dark)}>
          <Moon size={14} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
  );
}

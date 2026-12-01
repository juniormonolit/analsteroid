'use client';
import { Moon, Sun } from 'lucide-react';
import { useTheme } from '@/lib/hooks/useTheme';

// Быстрый переключатель «Светлая / Тёмная» в левом меню, под шапкой с гирляндой
// (правка владельца 01.12). Тот же useTheme, что в ЛК: сохраняется в users.theme.
// Свёрнутое меню — одна иконка-кнопка (переключает на противоположную).
export function ThemeQuickToggle({ collapsed }: { collapsed: boolean }) {
  const { theme, setTheme } = useTheme();
  const dark = theme === 'dark';
  if (collapsed) {
    return (
      <div className="flex justify-center px-2 pt-2">
        <button type="button" onClick={() => setTheme(dark ? 'light' : 'dark')}
          title={dark ? 'Светлая тема' : 'Тёмная тема'} aria-label={dark ? 'Включить светлую тему' : 'Включить тёмную тему'}
          className="inline-flex h-11 w-11 items-center justify-center rounded-[10px] text-[var(--color-sidebar-text)] hover:bg-[var(--color-bg-hover)]">
          {dark ? <Sun size={18} /> : <Moon size={18} />}
        </button>
      </div>
    );
  }
  const btn = (on: boolean) => `flex flex-1 min-w-0 items-center justify-center gap-1.5 rounded-[8px] min-h-9 text-[12.5px] font-medium transition-colors ${on
    ? 'bg-[var(--color-accent)] text-[var(--color-text-inverse)]'
    : 'text-[var(--color-sidebar-text)] hover:bg-[var(--color-bg-hover)]'}`;
  return (
    <div role="radiogroup" aria-label="Тема оформления" className="mx-3 mt-2 flex min-w-0 gap-1 rounded-[10px] border border-[var(--color-sidebar-border)] p-0.5">
      <button type="button" role="radio" aria-checked={!dark} onClick={() => setTheme('light')} className={btn(!dark)}>
        <Sun size={14} aria-hidden /> Светлая
      </button>
      <button type="button" role="radio" aria-checked={dark} onClick={() => setTheme('dark')} className={btn(dark)}>
        <Moon size={14} aria-hidden /> Тёмная
      </button>
    </div>
  );
}

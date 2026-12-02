'use client';
// ЛК → Настройки: личный выбор зимнего оформления «полностью / без анимации / выкл» и
// город, по погоде которого идёт снег (BACKLOG «Зимнее оформление», общие условия).
// Хранится в браузере (localStorage, как сугроб): выбор на устройстве — телефону можно
// «без анимации», а рабочему компьютеру «полностью». Показывается только в сезон.

import { Snowflake } from 'lucide-react';
import { SearchSelect } from '@/components/ui/SearchSelect';
import { WEATHER_CITIES, type WeatherCity } from '@/lib/weather/openMeteo';
import { WINTER_PREF_LABEL, WINTER_PREF_ORDER } from './season';
import { useWinter } from './WinterProvider';

const CITY_OPTIONS = (Object.keys(WEATHER_CITIES) as WeatherCity[]).map(c => ({ value: c, label: WEATHER_CITIES[c].label }));

export function WinterSettingsCard({ className }: { className: string }) {
  const w = useWinter();
  // Вне сезона (и вне провайдера) настройке нечего настраивать. «Выкл» — тоже сезон:
  // карточка должна остаться, чтобы зиму можно было вернуть.
  if (!w || (!w.active && w.pref !== 'off')) return null;
  return (
    <div className={className}>
      <div className="flex items-center gap-2 mb-2">
        <Snowflake size={15} className="text-[var(--color-text-muted)]" />
        <h2 className="text-sm font-semibold text-[var(--color-text)]">Зимнее оформление</h2>
      </div>
      <p className="text-sm text-[var(--color-text-muted)] mb-3">
        Снег, сугроб и гирлянда до 15 января. Запоминается на этом устройстве.
      </p>
      <div className="flex flex-wrap gap-2 text-sm">
        {WINTER_PREF_ORDER.map(p => (
          <button
            key={p}
            onClick={() => w.setPref(p)}
            className={`min-h-11 rounded-lg border px-4 py-1.5 transition-colors ${
              w.pref === p
                ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-text-inverse)]'
                : 'border-[var(--color-border)] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'
            }`}
          >
            {WINTER_PREF_LABEL[p]}
          </button>
        ))}
      </div>
      {w.pref !== 'off' && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <span className="text-[var(--color-text-muted)]">Лёгкий снег идёт весь сезон, гуще — по погоде в городе</span>
          <SearchSelect
            options={CITY_OPTIONS}
            value={w.city}
            onChange={v => w.setCity(v as WeatherCity)}
            ariaLabel="Город для погоды"
            className="w-40"
          />
          {w.weather && (
            <span className="text-xs text-[var(--color-text-muted)]">
              {w.weather.snowing ? 'сейчас идёт снег' : 'сейчас без снега'}
              {w.weather.temperature != null && `, ${Math.round(w.weather.temperature)}°`}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

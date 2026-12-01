'use client';
// «Настройки → Зима — песочница» (просьба владельца 01.12: «сделай демо зиму в настройках,
// чтобы можно было играться»). Две части:
//   1) флаг winter_decor — ГЛОБАЛЬНО для всех пользователей (вкл / выкл / авто по датам);
//   2) личные переопределения — только в localStorage браузера этого админа (погода,
//      температура для инея, сугроб). Действуют на всё приложение вокруг; пока включены,
//      в углу экрана висит плашка «Включены демо-переопределения · сбросить».

import { useEffect, useState } from 'react';
import { Snowflake, Users, User } from 'lucide-react';
import { useWinter, type WinterSandbox as Sandbox } from './WinterProvider';
import { FROST_STEPS } from './frost';

type FlagValue = boolean | null;
const FLAG_OPTIONS: [string, string, FlagValue][] = [
  ['auto', 'Авто по датам (1.12–15.01)', null],
  ['on', 'Включено', true],
  ['off', 'Выключено', false],
];
const WEATHER_OPTIONS: [string, string][] = [['real', 'Настоящая'], ['snow', 'Снегопад'], ['blizzard', 'Метель'], ['clear', 'Ясно']];

const card = 'rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-4 sm:p-5';
const fmtT = (t: number) => `${t > 0 ? '+' : t < 0 ? '−' : ''}${Math.abs(Math.round(t))} °C`;

function Seg({ value, options, onChange, disabled }: {
  value: string; options: [string, string][]; onChange: (v: string) => void; disabled?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-2 text-sm">
      {options.map(([v, l]) => (
        <button
          key={v}
          type="button"
          disabled={disabled}
          onClick={() => onChange(v)}
          className={`min-h-11 rounded-lg border px-4 py-1.5 transition-colors disabled:opacity-50 ${
            value === v
              ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-text-inverse)]'
              : 'border-[var(--color-border)] text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'
          }`}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

export function WinterSandboxPage() {
  const w = useWinter();
  const [flag, setFlag] = useState<FlagValue | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/winter/flag', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j: { value: FlagValue }) => setFlag(j.value))
      .catch(() => setErr('Не удалось прочитать флаг'));
  }, []);

  async function saveFlag(v: FlagValue) {
    setSaving(true); setErr(null);
    try {
      const r = await fetch('/api/winter/flag', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ value: v }),
      });
      if (!r.ok) throw new Error(String(r.status));
      setFlag(v);
      w?.refresh();
    } catch {
      setErr('Не удалось сохранить флаг');
    } finally {
      setSaving(false);
    }
  }

  if (!w) return null;
  const sb: Sandbox = w.sandbox ?? {};
  const patch = w.patchSandbox;
  const realT = w.weather?.temperature;
  const shownT = sb.temperature ?? (realT != null ? Math.round(realT) : 0);
  const flagKey = flag === undefined ? '' : FLAG_OPTIONS.find(o => o[2] === flag)?.[0] ?? 'auto';

  return (
    <div className="h-full overflow-y-auto overflow-x-hidden">
      <div className="max-w-3xl p-4 sm:p-6 flex flex-col gap-4">
        <div className="flex items-center gap-2">
          <Snowflake size={20} className="text-[var(--color-accent)]" />
          <h1 className="text-lg font-semibold text-[var(--color-text)]">Зима — песочница</h1>
        </div>

        {/* 1. Глобальный флаг */}
        <div className={card}>
          <div className="flex items-center gap-2 mb-1">
            <Users size={15} className="text-[var(--color-text-muted)]" />
            <h2 className="text-sm font-semibold text-[var(--color-text)]">Зимнее оформление у всех пользователей</h2>
          </div>
          <p className="text-sm text-[var(--color-text-muted)] mb-3">
            Действует сразу на всех. «Выключено» гасит снег, иней, гирлянду и шапку Монолитика у каждого;
            у открытых вкладок — при следующем обновлении погоды (до 30 минут) или перезагрузке.
          </p>
          <Seg value={flagKey} options={FLAG_OPTIONS.map(([k, l]) => [k, l])} disabled={saving || flag === undefined}
            onChange={k => void saveFlag(FLAG_OPTIONS.find(o => o[0] === k)![2])} />
          {err && <p className="mt-2 text-xs text-[var(--color-negative)]">{err}</p>}
          {!w.active && flag !== false && (
            <p className="mt-2 text-xs text-[var(--color-text-muted)]">
              У вас зима сейчас не видна: выключена в ЛК («Настройки → Зимнее оформление») или вне окна дат.
            </p>
          )}
        </div>

        {/* 2. Личные переопределения */}
        <div className={card}>
          <div className="flex items-center gap-2 mb-1">
            <User size={15} className="text-[var(--color-text-muted)]" />
            <h2 className="text-sm font-semibold text-[var(--color-text)]">Только для вас: демо-переопределения</h2>
          </div>
          <p className="text-sm text-[var(--color-text-muted)] mb-4">
            Хранятся в этом браузере, другие пользователи их не видят. Действуют на всё приложение — откройте
            любой раздел и посмотрите снег, иней и сугроб. Пока включены, в углу экрана висит напоминание.
          </p>

          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <span className="text-sm text-[var(--color-text-muted)]">
                Погода{w.weather && !sb.weather ? ` (сейчас: ${w.weather.snowing ? 'снег' : 'без снега'})` : ''}
              </span>
              <Seg value={sb.weather ?? 'real'} options={WEATHER_OPTIONS}
                onChange={v => patch({ weather: v === 'real' ? undefined : (v as Sandbox['weather']) })} />
            </div>

            <label className="flex flex-col gap-1.5">
              <span className="text-sm text-[var(--color-text-muted)]">
                Температура для инея: <b className="text-[var(--color-text)] tabular-nums">{fmtT(shownT)}</b>
                {sb.temperature === undefined ? ' (настоящая)' : ''} · иней {w.frost} из {FROST_STEPS}
              </span>
              <input
                type="range" min={-20} max={5} step={1} value={shownT}
                onChange={e => patch({ temperature: Number(e.target.value) })}
                className="w-full min-h-11 accent-[var(--color-accent)]"
                aria-label="Температура для инея"
              />
              <span className="flex justify-between text-xs text-[var(--color-text-muted)]"><span>−20 °C</span><span>+5 °C</span></span>
            </label>

            <div className="flex flex-col gap-1.5">
              <span className="text-sm text-[var(--color-text-muted)]">
                Сугроб: {Math.round(w.level * 100)}% потолка · уборок {w.cleans}
              </span>
              <div className="flex flex-wrap gap-2 text-sm">
                <button type="button" onClick={() => w.addSnow(0.25)}
                  className="min-h-11 rounded-lg border border-[var(--color-border)] px-4 hover:bg-[var(--color-bg-hover)]">
                  Насыпать сугроб быстро
                </button>
                <button type="button" onClick={() => w.requestClean()}
                  className="min-h-11 rounded-lg border border-[var(--color-border)] px-4 hover:bg-[var(--color-bg-hover)]">
                  Почистить
                </button>
                <button type="button" onClick={() => w.setSandbox(null)} disabled={!w.sandbox}
                  className="min-h-11 rounded-lg border border-[var(--color-border)] px-4 hover:bg-[var(--color-bg-hover)] disabled:opacity-50">
                  Сбросить переопределения
                </button>
              </div>
              <span className="text-xs text-[var(--color-text-muted)]">
                Сугроб и уборки — ваши настоящие (в этом браузере), не демо: сброс переопределений их не трогает.
                Почистить можно и кликом по Монолитику в шапке.
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

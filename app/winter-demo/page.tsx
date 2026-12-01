'use client';
// ВРЕМЕННАЯ витрина зимнего оформления для владельца (01.12) — УБРАТЬ ПЕРЕД ВЛИВАНИЕМ
// вместе со строкой '/winter-demo' в PUBLIC (proxy.ts). Локально нет system-БД, вход
// не работает, поэтому здесь — копия оболочки AppShell (сайдбар, шапка, нижнее меню)
// с выдуманными данными и переключателями для показа. Сам зимний слой — настоящий
// (features/winter), тот же, что подключён в AppShell.

import { useEffect, useState } from 'react';
import { BarChart3, Eye, Home, KanbanSquare, Snowflake, User, Users } from 'lucide-react';
import { KulikovHead, KulikovLockup } from '@/components/ui/KulikovBrand';
import { NoData } from '@/components/ui/NoData';
import { BottomTabBar } from '@/components/layout/BottomTabBar';
import { WinterProvider, useWinter, type WinterDemo } from '@/features/winter/WinterProvider';
import { SnowLayer } from '@/features/winter/SnowLayer';
import { NewYearCountdown, WinterGarland } from '@/features/winter/WinterDecor';
import { WinterSettingsCard } from '@/features/winter/WinterSettingsCard';

type Theme = 'light' | 'dark';

const NAV: [typeof Home, string, boolean][] = [
  [Home, 'Главная', true], [BarChart3, 'Отчёты', false], [KanbanSquare, 'Канбан повторных', false],
  [Eye, 'Большой брат', false], [Users, 'Задачник', false], [User, 'Личный кабинет', false],
];
const KPI: [string, string, string, boolean][] = [
  ['Продажи, декабрь', '41,8 млн ₽', '+8,2% к ноябрю', true],
  ['Выполнение плана', '62%', '−3,1 п.п.', false],
  ['Сделки в работе', '1 204', '+2%', true],
  ['CR Сделка → Продажа', '23,4%', '+0,6 п.п.', true],
];
const ROWS: [string, number, number, number, number][] = [
  ['Кравцова Елена', 4_820_000, 31, 126, 24.6],
  ['Белов Дмитрий', 3_910_000, 27, 118, 22.9],
  ['Ахмедов Руслан', 3_440_000, 22, 97, 22.7],
  ['Соколова Мария', 2_760_000, 19, 101, 18.8],
  ['Гусев Павел', 2_105_000, 14, 88, 15.9],
  ['Орлова Татьяна', 1_480_000, 11, 73, 15.1],
];
const KANBAN: [string, [string, string, string][]][] = [
  ['Позвонить', [['ООО «СтройДом»', 'газобетон D500, 32 м³', '186 тыс. ₽'], ['ИП Логинов', 'кирпич облицовочный', '94 тыс. ₽']]],
  ['Договорились', [['Сергей, Подольск', 'газобетон D400, 58 м³', '312 тыс. ₽']]],
  ['Отгрузка', [['ЖСК «Северный»', 'кладочная смесь, 4 т', '61 тыс. ₽'], ['Анна, Химки', 'утеплитель 150 мм', '128 тыс. ₽']]],
];
const rub = (v: number) => v.toLocaleString('ru-RU');
const fmtTemp = (t: number) => (t > 0 ? `+${t}` : t < 0 ? `−${-t}` : '0') + ' °C';

export default function WinterDemoPage() {
  const [theme, setTheme] = useState<Theme>('dark');
  const [demo, setDemo] = useState<WinterDemo>({ enabled: true, weather: 'snow', temperature: -8 });
  useEffect(() => {
    const q = new URLSearchParams(location.search).get('theme');
    if (q === 'light') setTheme('light');
  }, []);
  useEffect(() => { document.documentElement.setAttribute('data-theme', theme); }, [theme]);

  return (
    <WinterProvider demo={demo}>
      <SnowLayer />
      <DemoShell theme={theme} setTheme={setTheme} demo={demo} setDemo={setDemo} />
    </WinterProvider>
  );
}

function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map(([v, l]) => (
        <button
          key={v}
          onClick={() => onChange(v)}
          className={`min-h-11 rounded-lg border px-3 text-sm transition-colors ${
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

function DemoShell({ theme, setTheme, demo, setDemo }: {
  theme: Theme; setTheme: (t: Theme) => void; demo: WinterDemo; setDemo: (d: WinterDemo) => void;
}) {
  const w = useWinter();
  const card = 'rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-4';

  return (
    <div className="flex h-dvh overflow-hidden bg-[var(--color-bg)] text-[var(--color-text)]">
      {/* сайдбар — как в AppShell */}
      <aside className="frost-panel relative hidden md:flex w-[256px] shrink-0 flex-col border-r border-[var(--color-sidebar-border)] bg-[var(--color-sidebar-bg)]">
        <div className="relative border-b border-[var(--color-sidebar-border)]">
          <a href="#" className="flex items-center pl-[22px] pr-3 pt-4 pb-3.5 min-w-0" title="На главную">
            <KulikovLockup />
          </a>
          <WinterGarland />
        </div>
        <nav className="p-2 pt-4 flex flex-col gap-0.5 text-sm">
          {NAV.map(([Icon, l, a]) => (
            <a key={l} href="#" className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 font-semibold ${a ? 'bg-[var(--color-sidebar-active-bg)] text-[var(--color-sidebar-active)]' : 'text-[var(--color-sidebar-text)] hover:bg-[var(--color-sidebar-hover-bg)]'}`}>
              <Icon size={16} className="text-[var(--color-accent)]" />{l}
            </a>
          ))}
        </nav>
      </aside>

      <div className="flex-1 flex flex-col overflow-hidden min-w-0">
        {/* мобильная шапка — как в AppShell */}
        <div className="md:hidden frost-panel relative flex items-center gap-1.5 h-12 px-3 bg-[var(--color-sidebar-bg)] border-b border-[var(--color-sidebar-border)] shrink-0">
          <a href="#" className="flex items-center gap-1.5 min-w-0" title="На главную">
            <KulikovHead size={30} className="flex" />
            <span className="text-[var(--color-sidebar-text)] font-semibold text-sm tracking-wide truncate">Монолитика</span>
          </a>
          <WinterGarland />
        </div>

        <main className="flex-1 h-full overflow-y-auto overflow-x-hidden">
          <div className="mx-auto w-full max-w-[1100px] p-4 md:p-6 flex flex-col gap-4">
            {/* пульт витрины */}
            <div className={`${card} flex flex-col gap-3`}>
              <div className="text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">Пульт витрины (только для показа)</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex flex-col gap-1 text-sm"><span className="text-[var(--color-text-muted)]">Тема</span>
                  <Seg value={theme} options={[['light', 'Светлая'], ['dark', 'Тёмная']]} onChange={setTheme} /></label>
                <label className="flex flex-col gap-1 text-sm"><span className="text-[var(--color-text-muted)]">Зима (флаг админа)</span>
                  <Seg value={demo.enabled ? 'on' : 'off'} options={[['on', 'Вкл'], ['off', 'Выкл']]} onChange={v => setDemo({ ...demo, enabled: v === 'on' })} /></label>
                <label className="flex flex-col gap-1 text-sm"><span className="text-[var(--color-text-muted)]">Погода за окном</span>
                  <Seg value={demo.weather ?? 'real'} options={[['snow', 'Снегопад'], ['clear', 'Ясно'], ['real', 'Настоящая']]} onChange={v => setDemo({ ...demo, weather: v === 'real' ? undefined : v })} /></label>
                <label className="flex flex-col gap-1 text-sm sm:col-span-2">
                  <span className="text-[var(--color-text-muted)]">
                    Температура за окном: <b className="text-[var(--color-text)] tabular-nums">{fmtTemp(demo.temperature ?? 0)}</b>
                    {' '}· иней {w?.frost ?? 0} из 15
                  </span>
                  <input
                    type="range" min={-20} max={5} step={1}
                    value={demo.temperature ?? 0}
                    onChange={e => setDemo({ ...demo, temperature: Number(e.target.value) })}
                    className="w-full min-h-11 accent-[var(--color-accent)]"
                    aria-label="Температура за окном"
                  />
                  <span className="flex justify-between text-xs text-[var(--color-text-muted)]"><span>−20 °C</span><span>+5 °C</span></span>
                </label>
                <div className="flex flex-col gap-1 text-sm"><span className="text-[var(--color-text-muted)]">Сугроб: {Math.round((w?.level ?? 0) * 100)}% потолка · уборок {w?.cleans ?? 0}</span>
                  <div className="flex flex-wrap gap-1.5">
                    <button onClick={() => w?.addSnow(0.25)} className="min-h-11 rounded-lg border border-[var(--color-border)] px-3 text-sm hover:bg-[var(--color-bg-hover)]">Насыпать сугроб быстро</button>
                    <button onClick={() => w?.requestClean()} className="min-h-11 rounded-lg border border-[var(--color-border)] px-3 text-sm hover:bg-[var(--color-bg-hover)]">Почистить</button>
                  </div>
                </div>
              </div>
              <p className="text-xs text-[var(--color-text-muted)]">
                В приложении сугроб растёт сам, днями, по реальному снегу в городе. Чистка — клик по Монолитику
                в шапке (на телефоне — по голове слева вверху).
                {w?.weather && ` Погода: ${w.weather.snowing ? 'снег' : 'без снега'}${w.weather.temperature != null ? `, ${Math.round(w.weather.temperature)}°` : ''}.`}
              </p>
            </div>

            {/* приветствие */}
            <div className="flex items-center justify-center gap-3 pt-4">
              <Snowflake size={28} className="winter-only text-[var(--color-accent)]" aria-hidden="true" />
              <h1 className="text-[26px] sm:text-[32px] font-semibold tracking-tight text-center">Добрый вечер, Анна</h1>
            </div>

            <NewYearCountdown planLeftRub={15_700_000} planLeftM3={1840} />

            {/* KPI */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {KPI.map(([l, v, d, up]) => (
                <div key={l} className={`frost-card ${card}`}>
                  <div className="text-xs text-[var(--color-text-muted)]">{l}</div>
                  <div className="text-2xl font-bold tabular-nums mt-1">{v}</div>
                  <div className={`text-xs font-semibold mt-1 ${up ? 'text-[var(--color-positive)]' : 'text-[var(--color-negative)]'}`}>{d}</div>
                </div>
              ))}
            </div>

            {/* таблица отчёта — без инея (читаемость) */}
            <div className={`${card} p-0 overflow-hidden`}>
              <div className="px-4 py-3 font-semibold text-sm border-b border-[var(--color-border)]">Продажи по менеджерам · декабрь</div>
              <div className="scroll-x">
                <table className="w-full min-w-[560px] text-sm">
                  <thead className="bg-[var(--color-table-header)] text-[var(--color-text-muted)] text-xs">
                    <tr>
                      <th className="text-left px-4 py-2 font-semibold">Менеджер</th>
                      <th className="text-right px-4 py-2 font-semibold">Продажи, ₽</th>
                      <th className="text-right px-4 py-2 font-semibold">Продаж</th>
                      <th className="text-right px-4 py-2 font-semibold">Сделок</th>
                      <th className="text-right px-4 py-2 font-semibold">CR, %</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ROWS.map(([n, s, c, d, cr]) => (
                      <tr key={n} className="border-t border-[var(--color-table-row-border)] hover:bg-[var(--color-table-row-hover)]">
                        <td className="px-4 py-2">{n}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{rub(s)}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{c}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{d}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{cr.toFixed(1).replace('.', ',')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* канбан повторных */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {KANBAN.map(([col, cards]) => (
                <div key={col} className="rounded-[var(--radius-lg)] bg-[var(--color-bg-hover)] p-2.5 flex flex-col gap-2">
                  <div className="px-1 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">{col} · {cards.length}</div>
                  {cards.map(([t, g, s]) => (
                    <div key={t} className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-3 text-sm">
                      <div className="font-semibold">{t}</div>
                      <div className="text-[var(--color-text-muted)] text-xs mt-0.5">{g}</div>
                      <div className="mt-2 font-semibold tabular-nums">{s}</div>
                    </div>
                  ))}
                </div>
              ))}
            </div>

            {/* пустое состояние */}
            <div className={card}><NoData what="продаж" /></div>

            {/* ЛК → Настройки: настоящая карточка */}
            <WinterSettingsCard className={card} />
            <div className="h-[34vh] md:h-[30vh]" aria-hidden="true" />
          </div>
        </main>
        <BottomTabBar onMore={() => {}} showRating />
      </div>
    </div>
  );
}

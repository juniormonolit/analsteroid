'use client';
// Состояние зимнего слоя на всю оболочку приложения: включена ли зима, с движением ли,
// погода, сугроб и уборка. Ставит data-season / data-season-motion на <html> — всё
// статичное оформление (шапка-шарф, гирлянда, иней, пустые состояния) дальше чистый CSS
// (app/styles/season-winter.css). Правила включения — features/winter/season.ts.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useAppMode } from '@/lib/hooks/useAppMode';
import { FrostGrower } from './FrostGrower';
import { frostStep } from './frost';
import type { WeatherCity } from '@/lib/weather/openMeteo';
import {
  LS_CITY, LS_CLEANS, LS_DRIFT, LS_FLAG, LS_PREF, driftGrowthPerHour, normalizePref, seasonEnabled, snowIntensity,
  type WinterMotion, type WinterPref, type WinterWeather,
} from './season';

/** Личные демо-переопределения админа («Настройки → Зима — песочница»). Живут только в
 *  localStorage его браузера — остальные пользователи их не видят и не получают. */
export interface WinterSandbox {
  /** Подменить погоду; undefined — настоящая. */
  weather?: 'snow' | 'blizzard' | 'clear';
  /** Подменить температуру за окном (для инея), °C; undefined — настоящая. */
  temperature?: number;
}
const LS_SANDBOX = 'winter.sandbox';

function normSandbox(v: WinterSandbox | null): WinterSandbox | null {
  if (!v || (v.weather === undefined && v.temperature === undefined)) return null;
  return { weather: v.weather, temperature: v.temperature };
}
function readSandbox(): WinterSandbox | null {
  try {
    const v = JSON.parse(localStorage.getItem(LS_SANDBOX) ?? 'null') as WinterSandbox | null;
    if (!v || (v.weather === undefined && v.temperature === undefined)) return null;
    return v;
  } catch { return null; }
}

interface WinterCtx {
  /** Зима включена (флаг/даты и личный выбор не «выкл»). */
  active: boolean;
  /** Сезон идёт (флаг админа/даты) — независимо от личного выбора. Нужен выключателю:
   *  при «Выключено» он должен остаться, чтобы зиму можно было вернуть. */
  seasonOn: boolean;
  motion: WinterMotion;
  /** Движение вообще возможно (не prefers-reduced-motion и не iframe Битрикса) —
   *  только тогда есть смысл показывать быструю кнопку ❄. */
  motionAllowed: boolean;
  /** Внутри iframe Битрикса — только статичное, без снега и сугроба. */
  embedded: boolean;
  pref: WinterPref;
  setPref: (p: WinterPref) => void;
  city: WeatherCity;
  setCity: (c: WeatherCity) => void;
  weather: WinterWeather | null;
  /** 0..1 — сила снегопада за окном. */
  intensity: number;
  /** Температура за окном, °C (null — неизвестна). */
  temperature: number | null;
  /** Ступень инея 0..15 (0 °C и теплее — 0, −15 и холоднее — 15). */
  frost: number;
  /** 0..1 — высота сугроба в долях потолка. */
  level: number;
  addSnow: (delta: number) => void;
  /** Сколько раз Монолитик чистил сугроб (бейдж «Дворник года» на 10). */
  cleans: number;
  /** Номер запрошенной уборки — SnowLayer запускает пробег при его росте. */
  cleanSeq: number;
  requestClean: () => void;
  finishClean: () => void;
  /** Флаг админа winter_decor (true/false) или null — авто по датам. */
  flag: boolean | null;
  /** Перечитать флаг и погоду с сервера (после смены флага в песочнице). */
  refresh: () => void;
  /** Личные демо-переопределения (null — нет). */
  sandbox: WinterSandbox | null;
  setSandbox: (s: WinterSandbox | null) => void;
  /** Поменять часть переопределений (поверх последнего состояния). */
  patchSandbox: (p: Partial<WinterSandbox>) => void;
}

const Ctx = createContext<WinterCtx | null>(null);

/** Состояние зимы; вне провайдера — «зима выключена» (страницы без AppShell). */
export function useWinter(): WinterCtx | null {
  return useContext(Ctx);
}

function lsGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function lsSet(key: string, v: string) {
  try { localStorage.setItem(key, v); } catch { /* приватный режим — не запоминаем */ }
}

function useReducedMotion(): boolean {
  const [rm, setRm] = useState(false);
  useEffect(() => {
    const mq = matchMedia('(prefers-reduced-motion: reduce)');
    const on = () => setRm(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return rm;
}

const WEATHER_REFRESH_MS = 30 * 60_000;
const DRIFT_TICK_MS = 60_000;
/** Сколько отсутствия засчитывать сугробу при возвращении: не больше 12 часов
 *  (погоду знаем только текущую — экстраполировать её на неделю нечестно). */
const AWAY_CAP_H = 12;

export function WinterProvider({ children }: { children: ReactNode }) {
  const { isBitrixIframe } = useAppMode();
  const reducedMotion = useReducedMotion();

  const [pref, setPrefState] = useState<WinterPref>('full');
  const [city, setCityState] = useState<WeatherCity>('msk');
  const [flag, setFlag] = useState<boolean | null>(null);
  const [realWeather, setRealWeather] = useState<WinterWeather | null>(null);
  const [level, setLevel] = useState(0);
  const [cleans, setCleans] = useState(0);
  const [cleanSeq, setCleanSeq] = useState(0);
  const lastAt = useRef<number | null>(null);
  const [ready, setReady] = useState(false);
  const [sandbox, setSandboxState] = useState<WinterSandbox | null>(null);
  const [reloadSeq, setReloadSeq] = useState(0);

  // Песочница: читаем при старте и ловим изменения из других вкладок (storage).
  // Готовность — состояние, а не ref (та же ловушка, что у сугроба выше): иначе первый
  // проход записи стёр бы сохранённое значение стартовым null.
  const [sandboxReady, setSandboxReady] = useState(false);
  useEffect(() => {
    setSandboxState(readSandbox());
    setSandboxReady(true);
    const onStorage = (e: StorageEvent) => { if (e.key === LS_SANDBOX) setSandboxState(readSandbox()); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  // Запись — эффектом от состояния: обновления функциональные, два быстрых изменения
  // подряд (погода, потом температура) не затирают друг друга.
  useEffect(() => {
    if (!sandboxReady) return;
    try {
      if (sandbox) localStorage.setItem(LS_SANDBOX, JSON.stringify(sandbox));
      else localStorage.removeItem(LS_SANDBOX);
    } catch { /* приватный режим — переопределение проживёт до перезагрузки */ }
  }, [sandbox, sandboxReady]);
  const setSandbox = useCallback((v: WinterSandbox | null) => setSandboxState(normSandbox(v)), []);
  const patchSandbox = useCallback((p: Partial<WinterSandbox>) => setSandboxState(prev => normSandbox({ ...prev, ...p })), []);
  const refresh = useCallback(() => setReloadSeq(n => n + 1), []);

  // Сохранение сугроба (перезагрузка его не чистит). Объявлено ДО загрузки: эффекты
  // монтирования идут по порядку, и иначе первый проход записал бы стартовый 0 поверх
  // сохранённой высоты раньше, чем загрузка успеет её прочитать.
  // Флаг ready — состояние, а не ref: в StrictMode эффекты гоняются дважды, и ref,
  // выставленный загрузкой, пропустил бы повторную запись нуля.
  useEffect(() => {
    if (!ready) return;
    lsSet(LS_DRIFT, JSON.stringify({ level, at: lastAt.current ?? Date.now() }));
  }, [level, ready]);

  // Личные настройки и сугроб — из localStorage после гидрации.
  useEffect(() => {
    setPrefState(normalizePref(lsGet(LS_PREF)));
    const c = lsGet(LS_CITY);
    if (c === 'spb' || c === 'msk' || c === 'krd') setCityState(c);
    const f = lsGet(LS_FLAG);
    if (f === 'true' || f === 'false') setFlag(f === 'true');
    try {
      const d = JSON.parse(lsGet(LS_DRIFT) ?? 'null') as { level?: number; at?: number } | null;
      if (d && typeof d.level === 'number') setLevel(Math.max(0, Math.min(1, d.level)));
      if (d && typeof d.at === 'number') lastAt.current = d.at;
    } catch { /* битое значение — начинаем с нуля */ }
    setCleans(Number(lsGet(LS_CLEANS)) || 0);
    setReady(true);
  }, []);

  const setPref = useCallback((p: WinterPref) => { setPrefState(p); lsSet(LS_PREF, p); }, []);
  const setCity = useCallback((c: WeatherCity) => { setCityState(c); lsSet(LS_CITY, c); }, []);

  // Флаг админа и погода — раз в 30 минут (сервер кэширует столько же).
  useEffect(() => {
    let dead = false;
    const load = async () => {
      try {
        const r = await fetch(`/api/winter?city=${city}`, { cache: 'no-store' });
        if (!r.ok) return;
        const j = await r.json() as { flag: boolean | null; weather: WinterWeather | null };
        if (dead) return;
        setFlag(j.flag);
        lsSet(LS_FLAG, String(j.flag));
        setRealWeather(j.weather);
      } catch { /* офлайн — оставляем что было */ }
    };
    void load();
    const t = setInterval(load, WEATHER_REFRESH_MS);
    return () => { dead = true; clearInterval(t); };
  }, [city, reloadSeq]);

  const weather: WinterWeather | null = useMemo(() => {
    const sw = sandbox?.weather;
    if (!sw) return realWeather;
    return {
      city,
      snowing: sw !== 'clear',
      snowfallCmH: sw === 'blizzard' ? 3 : sw === 'snow' ? 0.8 : 0,
      windKmh: sw === 'blizzard' ? 55 : 8,
      temperature: realWeather?.temperature ?? (sw === 'clear' ? -11 : -6),
      fetchedAt: new Date().toISOString(),
    };
  }, [sandbox?.weather, realWeather, city]);

  const seasonOn = seasonEnabled(flag);
  const active = seasonOn && pref !== 'off';
  const motionAllowed = !reducedMotion && !isBitrixIframe;
  const motion: WinterMotion = pref === 'static' || !motionAllowed ? 'static' : 'full';
  const intensity = active ? snowIntensity(weather) : 0;
  const temperature = sandbox?.temperature ?? weather?.temperature ?? null;
  const frost = active ? frostStep(temperature) : 0;

  // Атрибуты на <html>.
  useEffect(() => {
    const el = document.documentElement;
    if (active) {
      el.setAttribute('data-season', 'winter');
      el.setAttribute('data-season-motion', motion);
    } else {
      el.removeAttribute('data-season');
      el.removeAttribute('data-season-motion');
    }
  }, [active, motion]);

  // Рост сугроба: по реальному времени × сила снега за окном. Нет данных о погоде —
  // ждём их, не сдвигая отметку времени (тогда при появлении погоды прирост досчитается).
  useEffect(() => {
    if (!ready || !active || isBitrixIframe || weather == null) return;
    const tick = () => {
      const now = Date.now();
      const prev = lastAt.current ?? now;
      const hours = Math.min(AWAY_CAP_H, Math.max(0, (now - prev) / 3_600_000));
      lastAt.current = now;
      const add = hours * driftGrowthPerHour(intensity);
      if (add > 0) setLevel(l => Math.min(1, l + add));
    };
    tick();
    const t = setInterval(tick, DRIFT_TICK_MS);
    return () => clearInterval(t);
  }, [ready, active, isBitrixIframe, weather, intensity]);

  const addSnow = useCallback((delta: number) => setLevel(l => Math.max(0, Math.min(1, l + delta))), []);
  const requestClean = useCallback(() => setCleanSeq(s => s + 1), []);
  const finishClean = useCallback(() => {
    setLevel(0);
    setCleans(n => { const v = n + 1; lsSet(LS_CLEANS, String(v)); return v; });
  }, []);

  // Клик по Монолитику (лого с data-winter-mascot) при заметном сугробе — уборка вместо
  // перехода на Главную. Сугроба нет — ссылка работает как обычно.
  const levelRef = useRef(level);
  useEffect(() => { levelRef.current = level; }, [level]);
  useEffect(() => {
    if (!active || isBitrixIframe) return;
    const onClick = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (!t?.closest?.('[data-winter-mascot]')) return;
      if (levelRef.current < 0.03) return;
      e.preventDefault();
      e.stopPropagation();
      requestClean();
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [active, isBitrixIframe, requestClean]);

  const value = useMemo<WinterCtx>(() => ({
    active, seasonOn, motion, motionAllowed, embedded: isBitrixIframe, pref, setPref, city, setCity, weather, intensity, temperature, frost,
    level, addSnow, cleans, cleanSeq, requestClean, finishClean, flag, refresh, sandbox, setSandbox, patchSandbox,
  }), [active, seasonOn, motion, motionAllowed, isBitrixIframe, pref, setPref, city, setCity, weather, intensity, temperature, frost, level, addSnow, cleans, cleanSeq, requestClean, finishClean, flag, refresh, sandbox, setSandbox, patchSandbox]);

  return (
    <Ctx.Provider value={value}>
      {children}
      {/* Иней по морозу за окном (п.6): рисунок у каждого блока свой, растёт по градусам */}
      <FrostGrower step={frost} animate={motion === 'full'} />
      {sandbox && active && !isBitrixIframe && <SandboxBadge onReset={() => setSandbox(null)} />}
    </Ctx.Provider>
  );
}

/** Плашка-напоминание админу: в его браузере включены демо-переопределения зимы. */
function SandboxBadge({ onReset }: { onReset: () => void }) {
  return (
    <div className="winter-sandbox-badge" role="status">
      <Link href="/settings/winter" className="underline-offset-2 hover:underline">Включены демо-переопределения зимы</Link>
      <span aria-hidden="true">·</span>
      <button type="button" onClick={onReset} className="tap-target font-semibold underline underline-offset-2">сбросить</button>
    </div>
  );
}

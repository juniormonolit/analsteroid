'use client';
// Состояние зимнего слоя на всю оболочку приложения: включена ли зима, с движением ли,
// погода, сугроб и уборка. Ставит data-season / data-season-motion на <html> — всё
// статичное оформление (шапка-шарф, гирлянда, иней, пустые состояния) дальше чистый CSS
// (app/styles/season-winter.css). Правила включения — features/winter/season.ts.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAppMode } from '@/lib/hooks/useAppMode';
import { FrostGrower } from './FrostGrower';
import { frostStep } from './frost';
import type { WeatherCity } from '@/lib/weather/openMeteo';
import {
  LS_CITY, LS_CLEANS, LS_DRIFT, LS_FLAG, LS_PREF, driftGrowthPerHour, normalizePref, seasonEnabled, snowIntensity,
  type WinterMotion, type WinterPref, type WinterWeather,
} from './season';

/** Переопределения для витрины /winter-demo (в приложении не используются). */
export interface WinterDemo {
  /** Включить зиму независимо от флага и дат. */
  enabled?: boolean;
  /** Подменить погоду: снегопад / ясно; undefined — настоящая. */
  weather?: 'snow' | 'clear';
  /** Подменить температуру за окном (ползунок витрины), °C. */
  temperature?: number;
}

interface WinterCtx {
  /** Зима включена (флаг/даты и личный выбор не «выкл»). */
  active: boolean;
  motion: WinterMotion;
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

export function WinterProvider({ children, demo }: { children: ReactNode; demo?: WinterDemo }) {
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
        const r = await fetch(`/api/winter?city=${city}`);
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
  }, [city]);

  const weather: WinterWeather | null = useMemo(() => {
    if (!demo?.weather) return realWeather;
    return {
      city, snowing: demo.weather === 'snow', snowfallCmH: demo.weather === 'snow' ? 0.8 : 0,
      temperature: demo.weather === 'snow' ? -6 : -11, fetchedAt: new Date().toISOString(),
    };
  }, [demo?.weather, realWeather, city]);

  const seasonOn = demo?.enabled ?? seasonEnabled(flag);
  const active = seasonOn && pref !== 'off';
  const motion: WinterMotion = pref === 'static' || reducedMotion || isBitrixIframe ? 'static' : 'full';
  const intensity = active ? snowIntensity(weather) : 0;
  const temperature = demo?.temperature ?? weather?.temperature ?? null;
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
    active, motion, embedded: isBitrixIframe, pref, setPref, city, setCity, weather, intensity, temperature, frost,
    level, addSnow, cleans, cleanSeq, requestClean, finishClean,
  }), [active, motion, isBitrixIframe, pref, setPref, city, setCity, weather, intensity, temperature, frost, level, addSnow, cleans, cleanSeq, requestClean, finishClean]);

  return (
    <Ctx.Provider value={value}>
      {children}
      {/* Иней по морозу за окном (п.6): рисунок у каждого блока свой, растёт по градусам */}
      <FrostGrower step={frost} animate={motion === 'full'} />
    </Ctx.Provider>
  );
}

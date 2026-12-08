// Зимнее оформление (решения владельца 01.12, BACKLOG «Зимнее оформление», пункты 1–6).
// Общие константы и чистые функции — без 'use client', импортируются и сервером
// (app/api/winter), и клиентом (WinterProvider).
//
// Слой живёт ПОВЕРХ тем «Светлая»/«Тёмная» и тем не трогает: атрибуты на <html>
//   data-season="winter"          — зима включена (статичное оформление: шапка, шарф,
//                                   гирлянда, иней, пустые состояния);
//   data-season-motion="full"     — плюс движение (падающий снег, бег с лопатой,
//                                   мигание гирлянды); "static" — без движения.
// CSS — app/styles/season-winter.css.
//
// Кто решает, включена ли зима (по убыванию силы):
//   1) флаг админа feature_flags.winter_decor: false — выключено у всех; true — включено
//      и вне окна дат (для проверки); строки нет — авто по датам;
//   2) окно дат 1 декабря — 15 января (включительно, по часам устройства);
//   3) личный выбор в ЛК: «полностью / без анимации / выкл» (localStorage);
//   4) среда: prefers-reduced-motion → без движения; iframe Битрикса → только статичное.

import type { WeatherCity } from '@/lib/weather/openMeteo';

export type WinterPref = 'full' | 'static' | 'off';
export type WinterMotion = 'full' | 'static';

export const WINTER_PREF_LABEL: Record<WinterPref, string> = {
  full: 'Полностью',
  static: 'Без анимации',
  off: 'Выключено',
};
export const WINTER_PREF_ORDER: WinterPref[] = ['full', 'static', 'off'];

/** Ключ флага админа в feature_flags. */
export const WINTER_FLAG_KEY = 'winter_decor';

/** localStorage: личный выбор, город, сугроб, уборки, последний ответ флага. */
export const LS_PREF = 'winter.pref';
export const LS_CITY = 'winter.city';
export const LS_DRIFT = 'winter.drift.v1';
export const LS_CLEANS = 'winter.cleans';
export const LS_FLAG = 'winter.flag';

export function normalizePref(raw: unknown): WinterPref {
  return raw === 'static' || raw === 'off' ? raw : 'full';
}

/** Окно сезона: 1.12 — 15.01 включительно. */
export function inWinterWindow(d: Date = new Date()): boolean {
  const m = d.getMonth();
  return m === 11 || (m === 0 && d.getDate() <= 15);
}

/** Флаг админа + окно дат → включена ли зима вообще. */
export function seasonEnabled(flag: boolean | null, d: Date = new Date()): boolean {
  if (flag === false) return false;
  if (flag === true) return true;
  return inWinterWindow(d);
}

/** Дней до Нового года (до полуночи 1 января); в январе — 0. */
export function daysToNewYear(d: Date = new Date()): number {
  if (d.getMonth() !== 11) return 0;
  const ny = new Date(d.getFullYear() + 1, 0, 1);
  const today = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((ny.getTime() - today.getTime()) / 86_400_000);
}

export function pluralDays(n: number): string {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return 'день';
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'дня';
  return 'дней';
}

export interface WinterWeather {
  city: WeatherCity;
  /** Идёт ли снег сейчас (snowfall > 0 или код погоды «снег»). */
  snowing: boolean;
  /** Интенсивность снегопада, см/ч (Open-Meteo current.snowfall). */
  snowfallCmH: number;
  temperature: number | null;
  /** Ветер, км/ч (метель — снег вбок). */
  windKmh?: number;
  /** Когда сервер взял данные у Open-Meteo, ISO. */
  fetchedAt: string;
}

/** Интенсивность снега 0..1 для числа снежинок и скорости сугроба.
 *  0 — снега нет; 0.25 — следы; 1 — от ~1.5 см/ч (сильный снегопад). */
export function snowIntensity(w: Pick<WinterWeather, 'snowing' | 'snowfallCmH'> | null): number {
  if (!w || !w.snowing) return 0;
  return Math.min(1, 0.25 + w.snowfallCmH / 2);
}

/** Фоновый снег в сезон, когда за окном снега «нет» (правка владельца 02.12: «В Москве
 *  сейчас идёт снег, а в Монолитике нет» — Open-Meteo по модели показывал «пасмурно»,
 *  и снег не шёл). Лёгкий: ~17 снежинок на телефоне, ~38 на десктопе (как «следы снега» по погоде). Влияет ТОЛЬКО на
 *  падающие снежинки; сугроб по-прежнему растёт лишь от настоящего снега (snowIntensity). */
export const AMBIENT_SNOW = 0.25;

/** Прирост сугроба (доля потолка) за час при данной интенсивности.
 *  Сугроб растёт ДНЯМИ: средний снег (≈0.5) заполняет потолок за ~4 суток
 *  непрерывного снегопада, сильный — за ~2. */
// 08.12 (жалоба «перестал снег копиться», «Монолитик не уходит на перекур»): раньше сугроб рос только от настоящего
// снега и на ~0,3 %/ч — до порога перекура (25 %) надо было ~80 часов снегопада. Теперь растёт и от фонового сезонного
// снега: ~1 %/ч без снега за окном (рабочий день — ~8 %), ~1,5–4 %/ч в снегопад.
export function driftGrowthPerHour(intensity: number): number {
  return Math.max(intensity, AMBIENT_SNOW) * 0.04;
}

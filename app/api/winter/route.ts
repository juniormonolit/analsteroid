import { NextRequest, NextResponse } from 'next/server';
import { WEATHER_CITIES, type WeatherCity } from '@/lib/weather/openMeteo';
import type { WinterWeather } from '@/features/winter/season';
import { readWinterFlag } from '@/features/winter/flagStore';

// Зимнее оформление (BACKLOG «Зимнее оформление», п.4): флаг админа + погода «за окном».
//
// Без сессии — осознанно: ответ одинаков для всех (флаг + погода одного из трёх городов),
// персональных данных нет; Open-Meteo дёргается не чаще раза в 30 минут на город, поэтому
// роут нельзя использовать как усилитель запросов наружу.
//
// Погода — Open-Meteo forecast (current), без ключа. Тот же провайдер, что и архив
// в lib/weather/openMeteo.ts (там только архив за прошлые недели).

const TTL_MS = 30 * 60_000;
const cache = new Map<WeatherCity, { at: number; data: WinterWeather | null }>();
// Коды WMO «снег»: 71/73/75 — снег, 77 — снежные зёрна, 85/86 — снежные ливни.
const SNOW_CODES = new Set([71, 73, 75, 77, 85, 86]);

async function readWeather(city: WeatherCity): Promise<WinterWeather | null> {
  const hit = cache.get(city);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.data;
  const c = WEATHER_CITIES[city];
  const url = 'https://api.open-meteo.com/v1/forecast'
    + `?latitude=${c.lat}&longitude=${c.lon}`
    + '&current=temperature_2m,snowfall,weather_code,wind_speed_10m&timezone=Europe%2FMoscow';
  let data: WinterWeather | null = null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8_000), cache: 'no-store' });
    if (res.ok) {
      const j = await res.json() as { current?: { temperature_2m?: number; snowfall?: number; weather_code?: number; wind_speed_10m?: number } };
      const snowfall = Number(j.current?.snowfall ?? 0) || 0;
      const code = Number(j.current?.weather_code ?? -1);
      data = {
        city,
        snowing: snowfall > 0 || SNOW_CODES.has(code),
        snowfallCmH: snowfall,
        temperature: typeof j.current?.temperature_2m === 'number' ? j.current.temperature_2m : null,
        windKmh: typeof j.current?.wind_speed_10m === 'number' ? j.current.wind_speed_10m : undefined,
        fetchedAt: new Date().toISOString(),
      };
    }
  } catch {
    /* сеть/таймаут — снега нет, повторим после TTL */
  }
  // Ошибку кэшируем на 5 минут, а не на 30: временный сбой не должен гасить снег на полчаса.
  cache.set(city, { at: data ? Date.now() : Date.now() - TTL_MS + 5 * 60_000, data });
  return data;
}

export async function GET(req: NextRequest) {
  const raw = req.nextUrl.searchParams.get('city');
  const city: WeatherCity = raw === 'spb' || raw === 'krd' ? raw : 'msk';
  const [flag, weather] = await Promise.all([readWinterFlag(), readWeather(city)]);
  return NextResponse.json({ flag, weather }, { headers: { 'Cache-Control': 'private, no-store' } });
}

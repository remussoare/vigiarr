/**
 * Open-Meteo weather client (free, no API key required, European high-res models).
 * Caches forecasts per coordinate pair for 15 minutes to stay polite and instant.
 */

export interface WeatherLocation {
  name: string;
  lat: number;
  lon: number;
  country?: string;
  admin1?: string;
}

export interface WeatherHourlyPoint {
  time: string;
  temp: number;
  condition: string;
  precipProb: number | null;
}

export interface WeatherDailyPoint {
  date: string;
  min: number;
  max: number;
  condition: string;
  precipProb: number | null;
}

export interface WeatherData {
  provider: 'open-meteo' | 'ha';
  temp: number | null;
  feels: number | null;
  condition: string;
  humidity: number | null;
  wind: number | null;
  pressure: number | null;
  visibility: number | null;
  uvIndex: number | null;
  name: string | null;
  sunrise?: string | null;
  sunset?: string | null;
  hourly?: WeatherHourlyPoint[];
  daily?: WeatherDailyPoint[];
  updatedAt?: number;
}

/** Maps WMO Weather interpretation codes (0–99) to Vigiarr's condition keys. */
export function wmoToCondition(code: number, isDay = true): string {
  if (code === 0) return isDay ? 'sunny' : 'clear-night';
  if (code === 1 || code === 2) return 'partlycloudy';
  if (code === 3) return 'cloudy';
  if (code === 45 || code === 48) return 'fog';
  if ((code >= 51 && code <= 57) || (code >= 61 && code <= 63) || code === 80 || code === 81) return 'rainy';
  if (code === 65 || code === 66 || code === 67 || code === 82) return 'pouring';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snowy';
  if (code === 95) return 'lightning';
  if (code === 96 || code === 99) return 'lightning-rainy';
  return 'cloudy';
}

const CACHE_TTL_MS = 15 * 60_000;
const cache = new Map<string, { at: number; data: WeatherData }>();

export function clearWeatherCache(): void {
  cache.clear();
}

export async function searchWeatherLocations(
  query: string,
  lang = 'es',
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<WeatherLocation[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=${encodeURIComponent(lang)}&format=json`;
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`open_meteo_geo_${res.status}`);
  const body = (await res.json()) as {
    results?: Array<{
      name?: string;
      latitude?: number;
      longitude?: number;
      country?: string;
      admin1?: string;
    }>;
  };
  return (body.results ?? [])
    .filter((r) => typeof r.name === 'string' && typeof r.latitude === 'number' && typeof r.longitude === 'number')
    .map((r) => ({
      name: r.name!,
      lat: Number(r.latitude!.toFixed(4)),
      lon: Number(r.longitude!.toFixed(4)),
      ...(r.country ? { country: r.country } : {}),
      ...(r.admin1 ? { admin1: r.admin1 } : {}),
    }));
}

export async function fetchOpenMeteoWeather(
  loc: WeatherLocation,
  opts: { fetchImpl?: typeof fetch; now?: number; force?: boolean } = {},
): Promise<WeatherData> {
  const now = opts.now ?? Date.now();
  const key = `${loc.lat.toFixed(3)},${loc.lon.toFixed(3)}`;
  const hit = cache.get(key);
  if (!opts.force && hit && now - hit.at < CACHE_TTL_MS) {
    return { ...hit.data, name: loc.name };
  }

  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const params = new URLSearchParams({
    latitude: String(loc.lat),
    longitude: String(loc.lon),
    current: 'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m,surface_pressure',
    hourly: 'temperature_2m,precipitation_probability,weather_code,is_day,uv_index',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,uv_index_max,sunrise,sunset',
    forecast_days: '7',
    forecast_hours: '24',
    timezone: 'auto',
  });
  const res = await fetchImpl(`https://api.open-meteo.com/v1/forecast?${params.toString()}`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`open_meteo_${res.status}`);
  const raw = (await res.json()) as {
    current?: {
      temperature_2m?: number;
      relative_humidity_2m?: number;
      apparent_temperature?: number;
      is_day?: number;
      weather_code?: number;
      wind_speed_10m?: number;
      surface_pressure?: number;
    };
    hourly?: {
      time?: string[];
      temperature_2m?: number[];
      precipitation_probability?: Array<number | null>;
      weather_code?: number[];
      is_day?: number[];
      uv_index?: Array<number | null>;
    };
    daily?: {
      time?: string[];
      weather_code?: number[];
      temperature_2m_max?: number[];
      temperature_2m_min?: number[];
      precipitation_probability_max?: Array<number | null>;
      uv_index_max?: Array<number | null>;
      sunrise?: string[];
      sunset?: string[];
    };
  };

  const cur = raw.current ?? {};
  const isDay = cur.is_day !== 0;
  const hTimes = raw.hourly?.time ?? [];
  const hourly: WeatherHourlyPoint[] = hTimes.slice(0, 24).map((time, i) => ({
    time,
    temp: raw.hourly?.temperature_2m?.[i] ?? 0,
    condition: wmoToCondition(raw.hourly?.weather_code?.[i] ?? 3, (raw.hourly?.is_day?.[i] ?? 1) !== 0),
    precipProb: raw.hourly?.precipitation_probability?.[i] ?? null,
  }));

  const dTimes = raw.daily?.time ?? [];
  const daily: WeatherDailyPoint[] = dTimes.slice(0, 7).map((date, i) => ({
    date,
    min: raw.daily?.temperature_2m_min?.[i] ?? 0,
    max: raw.daily?.temperature_2m_max?.[i] ?? 0,
    condition: wmoToCondition(raw.daily?.weather_code?.[i] ?? 3, true),
    precipProb: raw.daily?.precipitation_probability_max?.[i] ?? null,
  }));

  const curUv = raw.hourly?.uv_index?.[0] ?? raw.daily?.uv_index_max?.[0] ?? null;

  const data: WeatherData = {
    provider: 'open-meteo',
    temp: typeof cur.temperature_2m === 'number' ? cur.temperature_2m : null,
    feels: typeof cur.apparent_temperature === 'number' ? cur.apparent_temperature : null,
    condition: wmoToCondition(cur.weather_code ?? 3, isDay),
    humidity: typeof cur.relative_humidity_2m === 'number' ? cur.relative_humidity_2m : null,
    wind: typeof cur.wind_speed_10m === 'number' ? cur.wind_speed_10m : null,
    pressure: typeof cur.surface_pressure === 'number' ? cur.surface_pressure : null,
    visibility: null,
    uvIndex: typeof curUv === 'number' ? Math.round(curUv * 10) / 10 : null,
    name: loc.name,
    sunrise: raw.daily?.sunrise?.[0] ?? null,
    sunset: raw.daily?.sunset?.[0] ?? null,
    hourly,
    daily,
    updatedAt: now,
  };

  if (cache.size > 32) cache.clear();
  cache.set(key, { at: now, data });
  return data;
}

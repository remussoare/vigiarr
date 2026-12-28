import { describe, it, expect, beforeEach } from 'vitest';
import { clearWeatherCache, fetchOpenMeteoWeather, searchWeatherLocations, wmoToCondition } from '../src/casa/weather.js';

beforeEach(() => clearWeatherCache());

describe('Open-Meteo weather client', () => {
  it('maps WMO codes to Vigiarr condition keys', () => {
    expect(wmoToCondition(0, true)).toBe('sunny');
    expect(wmoToCondition(0, false)).toBe('clear-night');
    expect(wmoToCondition(2, true)).toBe('partlycloudy');
    expect(wmoToCondition(3, true)).toBe('cloudy');
    expect(wmoToCondition(45, true)).toBe('fog');
    expect(wmoToCondition(61, true)).toBe('rainy');
    expect(wmoToCondition(82, true)).toBe('pouring');
    expect(wmoToCondition(73, true)).toBe('snowy');
    expect(wmoToCondition(95, true)).toBe('lightning');
    expect(wmoToCondition(99, true)).toBe('lightning-rainy');
  });

  it('searches locations via geocoding API', async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          results: [{ name: 'Madrid', latitude: 40.4168, longitude: -3.7038, country: 'Spain', admin1: 'Madrid' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    const res = await searchWeatherLocations('Madrid', 'es', fakeFetch);
    expect(res).toEqual([{ name: 'Madrid', lat: 40.4168, lon: -3.7038, country: 'Spain', admin1: 'Madrid' }]);
  });

  it('fetches and caches current + hourly + daily forecast for 15 minutes', async () => {
    let calls = 0;
    const fakeFetch: typeof fetch = async () => {
      calls++;
      return new Response(
        JSON.stringify({
          current: {
            temperature_2m: 14.5,
            relative_humidity_2m: 62,
            apparent_temperature: 13.2,
            is_day: 1,
            weather_code: 2,
            wind_speed_10m: 12.4,
            surface_pressure: 1018.2,
          },
          hourly: {
            time: ['2026-12-24T21:00', '2026-12-24T22:00'],
            temperature_2m: [14.5, 13.8],
            precipitation_probability: [10, 25],
            weather_code: [2, 61],
            is_day: [0, 0],
            uv_index: [1.5, 0],
          },
          daily: {
            time: ['2026-12-24', '2026-12-25'],
            weather_code: [2, 61],
            temperature_2m_max: [16.2, 14.0],
            temperature_2m_min: [5.1, 4.3],
            precipitation_probability_max: [25, 70],
            uv_index_max: [3.2, 2.1],
            sunrise: ['2026-12-24T08:35', '2026-12-25T08:36'],
            sunset: ['2026-12-24T17:52', '2026-12-25T17:53'],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const loc = { name: 'Madrid', lat: 40.4168, lon: -3.7038 };
    const first = await fetchOpenMeteoWeather(loc, { fetchImpl: fakeFetch, now: 1_000_000 });
    const second = await fetchOpenMeteoWeather(loc, { fetchImpl: fakeFetch, now: 1_000_000 + 60_000 });
    expect(calls).toBe(1);
    expect(first.provider).toBe('open-meteo');
    expect(first.temp).toBe(14.5);
    expect(first.condition).toBe('partlycloudy');
    expect(first.hourly).toHaveLength(2);
    expect(first.daily).toHaveLength(2);
    expect(second.temp).toBe(14.5);
  });
});

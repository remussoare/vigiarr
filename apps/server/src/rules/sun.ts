/**
 * Sunrise and sunset using the sunrise equation (the same approximation Home Assistant uses,
 * with −0.833° of refraction). `dayMs`: any moment of the day to compute (preferably noon).
 * Returns UTC milliseconds; if the sun does not rise or set that day (polar latitudes), NaN.
 */
export function sunTimes(dayMs: number, lat: number, lon: number): { sunrise: number; sunset: number } {
  const rad = Math.PI / 180;
  const jd = dayMs / 86_400_000 + 2_440_587.5;
  const n = Math.round(jd - 2_451_545.0 + 0.0008);
  const jStar = n - lon / 360;
  const m = (357.5291 + 0.98560028 * jStar) % 360;
  const c = 1.9148 * Math.sin(m * rad) + 0.02 * Math.sin(2 * m * rad) + 0.0003 * Math.sin(3 * m * rad);
  const lambda = (m + c + 180 + 102.9372) % 360;
  const jTransit = 2_451_545.0 + jStar + 0.0053 * Math.sin(m * rad) - 0.0069 * Math.sin(2 * lambda * rad);
  const decl = Math.asin(Math.sin(lambda * rad) * Math.sin(23.4397 * rad));
  const cosW = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * Math.sin(decl)) / (Math.cos(lat * rad) * Math.cos(decl));
  if (cosW < -1 || cosW > 1) return { sunrise: NaN, sunset: NaN };
  const w = Math.acos(cosW) / rad;
  const toMs = (j: number) => (j - 2_440_587.5) * 86_400_000;
  return { sunrise: toMs(jTransit - w / 360), sunset: toMs(jTransit + w / 360) };
}

/** Home location: Home Assistant's `zone.home`, falling back to Open-Meteo `weatherLocation` settings. */
export function homeLocation(
  states: Record<string, { attributes: Record<string, unknown> }> | undefined,
  fallback?: { lat: number; lon: number } | null,
): { lat: number; lon: number } | null {
  const a = states?.['zone.home']?.attributes;
  const lat = Number(a?.latitude);
  const lon = Number(a?.longitude);
  if (Number.isFinite(lat) && Number.isFinite(lon)) return { lat, lon };
  if (fallback && Number.isFinite(fallback.lat) && Number.isFinite(fallback.lon)) {
    return { lat: fallback.lat, lon: fallback.lon };
  }
  return null;
}

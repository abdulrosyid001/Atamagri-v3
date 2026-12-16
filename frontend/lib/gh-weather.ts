// Prakiraan cuaca singkat dari Open-Meteo (gratis, tanpa API key).
// Hanya dipakai bila koordinat greenhouse diisi di Pengaturan.
const CACHE_MS = 30 * 60 * 1000;
const cache = new Map<string, { at: number; text: string }>();

export async function getForecastText(lat: unknown, lon: unknown): Promise<string | undefined> {
  if (typeof lat !== 'number' || typeof lon !== 'number') return undefined;
  // Dibulatkan ~1 km: cukup untuk cuaca, tanpa membuka lokasi persis
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.text;
  try {
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}` +
      '&hourly=temperature_2m,precipitation_probability,precipitation&forecast_hours=12&timezone=Asia%2FJakarta';
    const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return undefined;
    const h = (await res.json())?.hourly;
    const nums = (a: unknown): number[] => (Array.isArray(a) ? a.filter((v) => typeof v === 'number') : []);
    const temps = nums(h?.temperature_2m);
    if (!temps.length) return undefined;
    const rain = nums(h?.precipitation).reduce((a, b) => a + b, 0);
    const prob = Math.max(0, ...nums(h?.precipitation_probability));
    const text = `suhu luar ${Math.min(...temps)}-${Math.max(...temps)} C, peluang hujan tertinggi ${prob}%, total hujan ${Math.round(rain * 10) / 10} mm`;
    cache.set(key, { at: Date.now(), text });
    return text;
  } catch {
    return undefined;
  }
}

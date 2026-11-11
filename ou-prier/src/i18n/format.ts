import type { Lang } from './translate';

/**
 * Locale-aware formatting that does not depend on `Intl` being complete on the device
 * (Hermes ships a reduced `Intl` on some Android builds), so results are predictable everywhere.
 */

export type DistanceUnit = 'km' | 'mi';

const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n));

/** Clock time in the device's time zone: "13:05" or "1:05 PM". */
export function formatClock(date: Date, use24h: boolean): string {
  const hours = date.getHours();
  const minutes = pad2(date.getMinutes());
  if (use24h) return `${pad2(hours)}:${minutes}`;
  const h12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${h12}:${minutes} ${hours < 12 ? 'AM' : 'PM'}`;
}

/** A duration given in minutes: "8 min", "1 h 05", "2 h". Never negative. */
export function formatDuration(totalMinutes: number): string {
  const minutes = Math.max(0, Math.round(totalMinutes));
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h` : `${h} h ${pad2(m)}`;
}

/** A countdown given in seconds: "1:05:09" or "05:09". Never negative. */
export function formatCountdown(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`;
}

function decimal(value: number, lang: Lang): string {
  const fixed = value.toFixed(1);
  return lang === 'fr' ? fixed.replace('.', ',') : fixed;
}

/** A distance given in metres: "350 m", "1,2 km", "0.4 mi", "12 km". */
export function formatDistance(meters: number, unit: DistanceUnit, lang: Lang): string {
  const m = Math.max(0, meters);
  if (unit === 'mi') {
    const feet = m * 3.28084;
    if (feet < 1000) return `${Math.round(feet / 10) * 10} ft`;
    const miles = m / 1609.344;
    return miles < 10 ? `${decimal(miles, lang)} mi` : `${Math.round(miles)} mi`;
  }
  if (m < 1000) return `${Math.max(10, Math.round(m / 10) * 10)} m`;
  const km = m / 1000;
  return km < 10 ? `${decimal(km, lang)} km` : `${Math.round(km)} km`;
}

export type RelativeAge =
  | { unit: 'today' }
  | { unit: 'days' | 'weeks' | 'months' | 'years'; count: number };

/** How long ago `iso` was, in the coarsest sensible unit. Future dates count as today. */
export function relativeAge(iso: string, now: Date = new Date()): RelativeAge | null {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return null;
  const days = Math.floor((now.getTime() - then) / 86_400_000);
  if (days < 1) return { unit: 'today' };
  if (days < 14) return { unit: 'days', count: days };
  if (days < 60) return { unit: 'weeks', count: Math.floor(days / 7) };
  if (days < 365) return { unit: 'months', count: Math.floor(days / 30) };
  return { unit: 'years', count: Math.floor(days / 365) };
}

/** Countries that mostly use miles for walking distances. */
export function defaultDistanceUnit(regionCode: string | null | undefined): DistanceUnit {
  return regionCode && ['US', 'GB', 'LR', 'MM'].includes(regionCode.toUpperCase()) ? 'mi' : 'km';
}

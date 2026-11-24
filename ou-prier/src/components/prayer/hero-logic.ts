import type { PrayerName, PrayerStatus } from '@/features/prayer/prayer-times';

/**
 * When a running prayer counts as "ending soon": the same 20 minutes after which the prayer
 * pill over the map turns to the warning colour (`PrayerBanner`). One notion of "soon" for
 * the whole app.
 */
export const ENDING_SOON_MINUTES = 20;

/**
 * How much of a time window has gone at `now`, from 0 (it has just begun, or not yet) to 1
 * (it is over). A window that ends before it starts — or a time that is not a number — gives 0
 * rather than a nonsense value.
 */
export function windowFraction(start: number, end: number, now: number): number {
  if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(now)) return 0;
  if (end <= start) return 0;
  const fraction = (now - start) / (end - start);
  return Math.min(1, Math.max(0, fraction));
}

/** True when a running prayer has `minutesRemaining` or less left. */
export function isEndingSoon(minutesRemaining: number | null): boolean {
  return minutesRemaining != null && minutesRemaining <= ENDING_SOON_MINUTES;
}

export type Hero = {
  /** `current`: a prayer is running. `next`: none is (sunrise to Dhuhr), the next one is shown. */
  kind: 'current' | 'next';
  name: PrayerName;
  /** The window the ring measures: the prayer's own, or the wait until the next one. */
  start: Date;
  end: Date;
  /** 0…1, how much of that window has gone. */
  fraction: number;
  /** Seconds until `end`, never negative. */
  secondsLeft: number;
  /** The running prayer is nearly over: ring and numerals take the warning colour. */
  endingSoon: boolean;
};

/**
 * What the hero of the prayer screen shows: the running prayer and how much of its window
 * has gone — or, between sunrise and Dhuhr, the next prayer and how much of the wait has gone
 * (the wait begins at sunrise, when Fajr ends).
 */
export function heroOf(status: PrayerStatus, now: Date): Hero {
  const t = now.getTime();
  if (status.current) {
    const { name, start, end } = status.current;
    const secondsLeft = Math.max(0, (end.getTime() - t) / 1000);
    return {
      kind: 'current',
      name,
      start,
      end,
      fraction: windowFraction(start.getTime(), end.getTime(), t),
      secondsLeft,
      endingSoon: isEndingSoon(secondsLeft / 60),
    };
  }
  const end = status.next.start;
  const sunrise = status.today.sunrise;
  // The wait starts at sunrise when that is before now and before the next prayer; otherwise
  // (a day boundary, odd data) the ring simply starts from now.
  const start = sunrise.getTime() <= t && sunrise.getTime() < end.getTime() ? sunrise : now;
  return {
    kind: 'next',
    name: status.next.name,
    start,
    end,
    fraction: windowFraction(start.getTime(), end.getTime(), t),
    secondsLeft: Math.max(0, (end.getTime() - t) / 1000),
    endingSoon: false,
  };
}

/** The fraction as a whole percentage for assistive technology (0…100). */
export function percentOf(fraction: number): number {
  return Math.round(Math.min(1, Math.max(0, Number.isFinite(fraction) ? fraction : 0)) * 100);
}

import {
  Coordinates,
  HighLatitudeRule,
  Madhab,
  PolarCircleResolution,
  PrayerTimes,
  Qibla,
  SunnahTimes,
} from 'adhan';

import type { LatLng } from '@/lib/geo';

import { parametersFor, type CalcMethodId } from './methods';

/** The five daily prayers, in order. Sunrise is a boundary, not a prayer. */
export const PRAYERS = ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha'] as const;
export type PrayerName = (typeof PRAYERS)[number];

export type MadhabSetting = 'shafi' | 'hanafi';
export type HighLatitudeSetting = 'auto' | 'middle' | 'seventh' | 'twilight';

export type PrayerSettings = {
  method: CalcMethodId;
  /** Only affects Asr: later with the Hanafi school. */
  madhab: MadhabSetting;
  /** How Fajr and Isha are bounded where twilight lasts all night in summer. */
  highLatitudeRule: HighLatitudeSetting;
};

export type DayTimes = {
  fajr: Date;
  sunrise: Date;
  dhuhr: Date;
  asr: Date;
  maghrib: Date;
  isha: Date;
  /** Halfway between Maghrib and the next Fajr: the preferred limit for Isha in several schools. */
  midnight: Date;
};

export type PrayerWindow = {
  name: PrayerName;
  start: Date;
  /** The moment the next period begins (sunrise for Fajr, next day's Fajr for Isha). */
  end: Date;
};

export type PrayerStatus = {
  /** The prayer whose time is running now, or null between sunrise and Dhuhr. */
  current: PrayerWindow | null;
  /** The next prayer to begin. */
  next: { name: PrayerName; start: Date };
  /** Times for the current day at the place (the day whose midday is closest to now). */
  today: DayTimes;
};

function highLatitudeRule(setting: HighLatitudeSetting, coordinates: Coordinates) {
  switch (setting) {
    case 'middle':
      return HighLatitudeRule.MiddleOfTheNight;
    case 'seventh':
      return HighLatitudeRule.SeventhOfTheNight;
    case 'twilight':
      return HighLatitudeRule.TwilightAngle;
    case 'auto':
      return HighLatitudeRule.recommended(coordinates);
  }
}

const isValidDate = (date: Date) => !Number.isNaN(date.getTime());

/**
 * Prayer times at `coords` for the calendar day of `date` (as seen by the device clock).
 * Returns null when they cannot be computed (invalid coordinates, or polar day/night that
 * even the nearest-latitude fallback cannot resolve).
 */
export function computeDayTimes(
  coords: LatLng,
  date: Date,
  settings: PrayerSettings,
): DayTimes | null {
  if (!Number.isFinite(coords.lat) || !Number.isFinite(coords.lng) || !isValidDate(date))
    return null;
  if (Math.abs(coords.lat) > 90 || Math.abs(coords.lng) > 180) return null;

  const coordinates = new Coordinates(coords.lat, coords.lng);
  const params = parametersFor(settings.method);
  params.madhab = settings.madhab === 'hanafi' ? Madhab.Hanafi : Madhab.Shafi;
  params.highLatitudeRule = highLatitudeRule(settings.highLatitudeRule, coordinates);
  // Inside the polar circles the sun may not rise or set: borrow the nearest latitude where it does.
  params.polarCircleResolution = PolarCircleResolution.AqrabBalad;

  let times: PrayerTimes;
  let midnight: Date;
  try {
    times = new PrayerTimes(coordinates, date, params);
    midnight = new SunnahTimes(times).middleOfTheNight;
  } catch {
    return null;
  }

  const result: DayTimes = {
    fajr: times.fajr,
    sunrise: times.sunrise,
    dhuhr: times.dhuhr,
    asr: times.asr,
    maghrib: times.maghrib,
    isha: times.isha,
    midnight,
  };
  return Object.values(result).every(isValidDate) ? result : null;
}

type TimelineEvent = { name: PrayerName | 'sunrise'; at: Date };

/**
 * Which prayer time is running at `now`, and which one comes next.
 *
 * Windows follow the common convention: each prayer lasts until the next period begins
 * (Fajr until sunrise, Isha until the next Fajr). Schools differ on preferred limits — for
 * instance Isha before the middle of the night — which the UI mentions without enforcing.
 *
 * The result does not depend on the device's time zone matching the place: several days are
 * laid out on one timeline and `now` is located on it, instead of trusting the device's
 * calendar date to be the local date at `coords`.
 */
export function getPrayerStatus(
  coords: LatLng,
  now: Date,
  settings: PrayerSettings,
): PrayerStatus | null {
  if (!isValidDate(now)) return null;

  const days: DayTimes[] = [];
  for (let offset = -2; offset <= 2; offset++) {
    // Noon on each calendar day: adding 24 h to `now` could skip a date around clock changes.
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, 12);
    const times = computeDayTimes(coords, day, settings);
    if (!times) return null;
    days.push(times);
  }

  const timeline: TimelineEvent[] = days
    .flatMap((day) => [
      { name: 'fajr' as const, at: day.fajr },
      { name: 'sunrise' as const, at: day.sunrise },
      { name: 'dhuhr' as const, at: day.dhuhr },
      { name: 'asr' as const, at: day.asr },
      { name: 'maghrib' as const, at: day.maghrib },
      { name: 'isha' as const, at: day.isha },
    ])
    .sort((a, b) => a.at.getTime() - b.at.getTime());

  const t = now.getTime();
  let index = -1;
  for (let i = 0; i < timeline.length; i++) {
    if (timeline[i].at.getTime() <= t) index = i;
    else break;
  }
  const upcoming = timeline.slice(index + 1);
  const nextPrayer = upcoming.find((event) => event.name !== 'sunrise');
  if (index < 0 || upcoming.length === 0 || !nextPrayer) return null;

  const latest = timeline[index];
  const current: PrayerWindow | null =
    latest.name === 'sunrise' ? null : { name: latest.name, start: latest.at, end: upcoming[0].at };

  // "Today" is the solar day at the place: the one whose midday is closest to now.
  const today = days.reduce((best, day) =>
    Math.abs(day.dhuhr.getTime() - t) < Math.abs(best.dhuhr.getTime() - t) ? day : best,
  );

  return {
    current,
    next: { name: nextPrayer.name as PrayerName, start: nextPrayer.at },
    today,
  };
}

/** Minutes left before the current prayer window closes, or null when no window is open. */
export function minutesLeft(status: PrayerStatus | null, now: Date): number | null {
  if (!status?.current) return null;
  return Math.max(0, (status.current.end.getTime() - now.getTime()) / 60_000);
}

export type Reachability = 'comfortable' | 'tight' | 'too_far';

/**
 * Can someone walk to a place and still pray before the window closes?
 * `prayerMinutes` is the time set aside for ablutions and the prayer itself.
 */
export function reachability(
  walkMinutes: number,
  minutesRemaining: number,
  prayerMinutes = 10,
): Reachability {
  const spare = minutesRemaining - walkMinutes - prayerMinutes;
  if (spare < 0) return 'too_far';
  return spare < 10 ? 'tight' : 'comfortable';
}

/** Direction of the Kaaba from `coords`, in degrees clockwise from true north. */
export function qiblaBearing(coords: LatLng): number {
  return Qibla(new Coordinates(coords.lat, coords.lng));
}

/** True on Fridays (device calendar), when the midday prayer is the congregational Jumu'a. */
export function isFriday(date: Date): boolean {
  return date.getDay() === 5;
}

import type { PrayerStatus } from '@/features/prayer/prayer-times';

import { ENDING_SOON_MINUTES, heroOf, isEndingSoon, percentOf, windowFraction } from './hero-logic';

const at = (hhmm: string) => new Date(`2026-11-11T${hhmm}:00`);

const day = {
  fajr: at('05:23'),
  sunrise: at('06:48'),
  dhuhr: at('11:39'),
  asr: at('14:05'),
  maghrib: at('16:28'),
  isha: at('17:53'),
  midnight: at('22:56'),
};

describe('windowFraction', () => {
  it('is the share of the window that has gone', () => {
    expect(windowFraction(0, 100, 0)).toBe(0);
    expect(windowFraction(0, 100, 25)).toBe(0.25);
    expect(windowFraction(0, 100, 100)).toBe(1);
  });

  it('is clamped to 0…1 before and after the window', () => {
    expect(windowFraction(100, 200, 50)).toBe(0);
    expect(windowFraction(100, 200, 250)).toBe(1);
  });

  it('is 0 when the window is empty or reversed, or a time is not a number', () => {
    expect(windowFraction(100, 100, 100)).toBe(0);
    expect(windowFraction(200, 100, 150)).toBe(0);
    expect(windowFraction(Number.NaN, 100, 50)).toBe(0);
    expect(windowFraction(0, Number.POSITIVE_INFINITY, 50)).toBe(0);
    expect(windowFraction(0, 100, Number.NaN)).toBe(0);
  });
});

describe('isEndingSoon', () => {
  it('follows the app-wide 20 minutes', () => {
    expect(ENDING_SOON_MINUTES).toBe(20);
    expect(isEndingSoon(null)).toBe(false);
    expect(isEndingSoon(45)).toBe(false);
    expect(isEndingSoon(20.01)).toBe(false);
    expect(isEndingSoon(20)).toBe(true);
    expect(isEndingSoon(0)).toBe(true);
  });
});

describe('heroOf', () => {
  it('measures the running prayer', () => {
    const status: PrayerStatus = {
      current: { name: 'dhuhr', start: day.dhuhr, end: day.asr },
      next: { name: 'asr', start: day.asr },
      today: day,
    };
    const hero = heroOf(status, at('12:30'));
    expect(hero.kind).toBe('current');
    expect(hero.name).toBe('dhuhr');
    expect(hero.secondsLeft).toBe(95 * 60);
    expect(hero.fraction).toBeCloseTo(51 / 146, 5);
    expect(hero.endingSoon).toBe(false);
    expect(heroOf(status, at('13:50')).endingSoon).toBe(true);
    expect(heroOf(status, at('15:00'))).toMatchObject({ fraction: 1, secondsLeft: 0 });
  });

  it('between sunrise and Dhuhr, measures the wait for Dhuhr from sunrise', () => {
    const status: PrayerStatus = {
      current: null,
      next: { name: 'dhuhr', start: day.dhuhr },
      today: day,
    };
    const hero = heroOf(status, at('09:00'));
    expect(hero.kind).toBe('next');
    expect(hero.name).toBe('dhuhr');
    expect(hero.start).toEqual(day.sunrise);
    expect(hero.end).toEqual(day.dhuhr);
    expect(hero.fraction).toBeCloseTo(132 / 291, 5);
    expect(hero.endingSoon).toBe(false);
  });

  it('starts the wait from now when sunrise is not behind it', () => {
    const status: PrayerStatus = {
      current: null,
      next: { name: 'dhuhr', start: day.dhuhr },
      today: { ...day, sunrise: at('10:00') },
    };
    const hero = heroOf(status, at('09:00'));
    expect(hero.fraction).toBe(0);
    expect(hero.start).toEqual(at('09:00'));
  });
});

describe('percentOf', () => {
  it('rounds to whole percents within 0…100', () => {
    expect(percentOf(0)).toBe(0);
    expect(percentOf(0.349)).toBe(35);
    expect(percentOf(1)).toBe(100);
    expect(percentOf(1.5)).toBe(100);
    expect(percentOf(-1)).toBe(0);
    expect(percentOf(Number.NaN)).toBe(0);
  });
});

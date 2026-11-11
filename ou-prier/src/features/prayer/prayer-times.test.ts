import { CALC_METHODS, defaultMethodForRegion, isCalcMethodId, parametersFor } from './methods';
import {
  computeDayTimes,
  getPrayerStatus,
  isFriday,
  minutesLeft,
  qiblaBearing,
  reachability,
  type PrayerSettings,
} from './prayer-times';

/**
 * Expected values below were checked against independent astronomical data for the day
 * (sunrise, solar noon and sunset in Montréal on 11 November 2026: 06:48, 11:39 and 16:28 EST),
 * not copied blindly from the library output.
 */

const MONTREAL = { lat: 45.5019, lng: -73.5674 };
const PARIS = { lat: 48.8566, lng: 2.3522 };
const TROMSO = { lat: 69.6492, lng: 18.9553 };

const ISNA: PrayerSettings = { method: 'isna', madhab: 'shafi', highLatitudeRule: 'auto' };

const utc = (iso: string) => new Date(`${iso}:00Z`);
const hhmm = (date: Date) => date.toISOString().slice(11, 16);
/** Minutes between two "HH:MM" clock strings on the same day. */
const diffMinutes = (a: string, b: string) => {
  const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  return Math.abs(toMin(a) - toMin(b));
};

describe('computeDayTimes', () => {
  it('matches known times for Montréal in November (UTC)', () => {
    const times = computeDayTimes(MONTREAL, utc('2026-11-11T17:00'), ISNA);
    expect(times).not.toBeNull();
    expect(diffMinutes(hhmm(times!.sunrise), '11:48')).toBeLessThanOrEqual(2);
    expect(diffMinutes(hhmm(times!.dhuhr), '16:39')).toBeLessThanOrEqual(2);
    expect(diffMinutes(hhmm(times!.maghrib), '21:28')).toBeLessThanOrEqual(2);
    expect(diffMinutes(hhmm(times!.fajr), '10:23')).toBeLessThanOrEqual(2);
    expect(diffMinutes(hhmm(times!.isha), '22:53')).toBeLessThanOrEqual(2);
  });

  it('keeps the five times in chronological order', () => {
    for (const method of CALC_METHODS) {
      for (const [place, day] of [
        [MONTREAL, '2026-11-11T17:00'],
        [MONTREAL, '2026-06-21T17:00'],
        [PARIS, '2026-06-21T12:00'],
        [PARIS, '2026-12-21T12:00'],
      ] as const) {
        const t = computeDayTimes(place, utc(day), {
          method,
          madhab: 'shafi',
          highLatitudeRule: 'auto',
        });
        expect(t).not.toBeNull();
        const order = [t!.fajr, t!.sunrise, t!.dhuhr, t!.asr, t!.maghrib, t!.isha].map((d) =>
          d.getTime(),
        );
        expect([...order].sort((a, b) => a - b)).toEqual(order);
      }
    }
  });

  it('makes Asr later with the Hanafi school and changes nothing else', () => {
    const shafi = computeDayTimes(MONTREAL, utc('2026-11-11T17:00'), ISNA)!;
    const hanafi = computeDayTimes(MONTREAL, utc('2026-11-11T17:00'), {
      ...ISNA,
      madhab: 'hanafi',
    })!;
    expect(hanafi.asr.getTime()).toBeGreaterThan(shafi.asr.getTime() + 20 * 60_000);
    expect(hanafi.dhuhr).toEqual(shafi.dhuhr);
    expect(hanafi.maghrib).toEqual(shafi.maghrib);
  });

  it('gives an earlier Fajr with a larger angle', () => {
    const day = utc('2026-11-11T12:00');
    const at12 = computeDayTimes(PARIS, day, {
      method: 'france_12',
      madhab: 'shafi',
      highLatitudeRule: 'auto',
    })!;
    const at18 = computeDayTimes(PARIS, day, {
      method: 'france_18',
      madhab: 'shafi',
      highLatitudeRule: 'auto',
    })!;
    expect(at18.fajr.getTime()).toBeLessThan(at12.fajr.getTime());
    expect(at18.isha.getTime()).toBeGreaterThan(at12.isha.getTime());
    expect(diffMinutes(hhmm(at12.fajr), '05:41')).toBeLessThanOrEqual(2);
  });

  it('still produces valid times inside the polar circle in summer', () => {
    const times = computeDayTimes(TROMSO, utc('2026-06-21T12:00'), {
      method: 'mwl',
      madhab: 'shafi',
      highLatitudeRule: 'auto',
    });
    expect(times).not.toBeNull();
    for (const value of Object.values(times!)) expect(Number.isNaN(value.getTime())).toBe(false);
  });

  it('never places Isha before sunset, even where the library does', () => {
    // Oslo on 20 August 2027 with the Egyptian method: the library answers 18:24 UTC for
    // Isha although the sun sets at 18:56. The days around it give about 20:12.
    const OSLO = { lat: 59.9139, lng: 10.7522 };
    const settings: PrayerSettings = { method: 'egypt', madhab: 'shafi', highLatitudeRule: 'auto' };
    const day = (date: number) => computeDayTimes(OSLO, new Date(2027, 7, date, 12), settings)!;
    const [before, odd, after] = [day(19), day(20), day(21)];
    expect(odd.isha.getTime()).toBeGreaterThan(odd.maghrib.getTime());
    expect(hhmm(odd.maghrib)).toBe('18:56');
    expect(diffMinutes(hhmm(odd.isha), hhmm(before.isha))).toBeLessThanOrEqual(5);
    expect(diffMinutes(hhmm(odd.isha), hhmm(after.isha))).toBeLessThanOrEqual(5);
    // Just after sunset it is Maghrib, with Isha still to come.
    const status = getPrayerStatus(OSLO, utc('2027-08-20T19:10'), settings)!;
    expect(status.current?.name).toBe('maghrib');
    expect(status.next.name).toBe('isha');
  });

  it('keeps every day of the year in order, for every method and rule, up to 60° north', () => {
    const cities = [MONTREAL, PARIS, { lat: 50.8503, lng: 4.3517 }, { lat: 59.9139, lng: 10.7522 }];
    const problems: string[] = [];
    for (const city of cities) {
      for (const id of CALC_METHODS) {
        for (const rule of ['auto', 'middle', 'seventh', 'twilight'] as const) {
          const settings: PrayerSettings = { method: id, madhab: 'shafi', highLatitudeRule: rule };
          for (let n = 0; n < 365; n += 3) {
            const times = computeDayTimes(city, new Date(2027, 0, 1 + n, 12), settings);
            if (!times) continue;
            const { fajr, sunrise, dhuhr, asr, maghrib, isha } = times;
            const ordered = [fajr, sunrise, dhuhr, asr, maghrib, isha].every(
              (time, i, all) => i === 0 || time.getTime() > all[i - 1].getTime(),
            );
            if (!ordered) problems.push(`${city.lat} ${id} ${rule} day ${n}`);
          }
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it('returns null for invalid input instead of throwing', () => {
    expect(computeDayTimes({ lat: Number.NaN, lng: 0 }, new Date(), ISNA)).toBeNull();
    expect(computeDayTimes({ lat: 120, lng: 0 }, new Date(), ISNA)).toBeNull();
    expect(computeDayTimes(MONTREAL, new Date('nope'), ISNA)).toBeNull();
  });
});

describe('getPrayerStatus', () => {
  // Montréal, 11 November 2026 (UTC): fajr 10:23, sunrise 11:48, dhuhr 16:39, asr 19:05,
  // maghrib 21:28, isha 22:53.
  const at = (iso: string) => getPrayerStatus(MONTREAL, utc(iso), ISNA)!;

  it('reports Dhuhr running until Asr at lunchtime', () => {
    const status = at('2026-11-11T17:30');
    expect(status.current?.name).toBe('dhuhr');
    expect(hhmm(status.current!.end)).toBe(hhmm(status.today.asr));
    expect(status.next.name).toBe('asr');
    const left = minutesLeft(status, utc('2026-11-11T17:30'))!;
    expect(left).toBeGreaterThan(90);
    expect(left).toBeLessThan(100);
  });

  it('reports no current prayer between sunrise and Dhuhr', () => {
    const status = at('2026-11-11T14:00');
    expect(status.current).toBeNull();
    expect(status.next.name).toBe('dhuhr');
    expect(minutesLeft(status, utc('2026-11-11T14:00'))).toBeNull();
  });

  it('reports Fajr running until sunrise', () => {
    const status = at('2026-11-11T11:00');
    expect(status.current?.name).toBe('fajr');
    expect(status.current!.end).toEqual(status.today.sunrise);
    expect(status.next.name).toBe('dhuhr');
  });

  it('walks through the afternoon and evening prayers', () => {
    expect(at('2026-11-11T20:00').current?.name).toBe('asr');
    expect(at('2026-11-11T20:00').next.name).toBe('maghrib');
    expect(at('2026-11-11T22:00').current?.name).toBe('maghrib');
    expect(at('2026-11-11T22:00').next.name).toBe('isha');
  });

  it('keeps Isha running overnight until the next Fajr', () => {
    const evening = at('2026-11-11T23:30');
    expect(evening.current?.name).toBe('isha');
    expect(evening.next.name).toBe('fajr');
    expect(evening.current!.end.getTime()).toBeGreaterThan(utc('2026-11-12T10:00').getTime());
    expect(evening.current!.end).toEqual(evening.next.start);

    // 05:00 UTC on the 12th is midnight in Montréal: still the Isha of the 11th.
    const night = at('2026-11-12T05:00');
    expect(night.current?.name).toBe('isha');
    expect(night.current!.start.getTime()).toBeLessThan(utc('2026-11-12T00:00').getTime());
    expect(night.next.name).toBe('fajr');
    expect(night.current!.end).toEqual(night.today.fajr);
  });

  it('switches exactly at the boundary', () => {
    const dhuhr = at('2026-11-11T17:00').today.dhuhr;
    const justBefore = getPrayerStatus(MONTREAL, new Date(dhuhr.getTime() - 1), ISNA)!;
    const exactly = getPrayerStatus(MONTREAL, dhuhr, ISNA)!;
    expect(justBefore.current).toBeNull();
    expect(exactly.current?.name).toBe('dhuhr');
  });

  it('does not depend on the device time zone matching the place', () => {
    // 00:30 UTC on 22 June is 20:30 on the 21st in Montréal: Asr is running (Maghrib is at 00:47 UTC).
    // A device whose calendar already says "22 June" must still get this right.
    const status = at('2026-06-22T00:30');
    expect(status.current?.name).toBe('asr');
    expect(status.next.name).toBe('maghrib');
    expect(hhmm(status.next.start)).toBe('00:47');
    // The schedule shown is the Montréal day in progress (Dhuhr at 16:57 UTC on the 21st).
    expect(status.today.dhuhr.toISOString().slice(0, 10)).toBe('2026-06-21');
  });

  it('shows the new day after local midnight', () => {
    // 05:30 UTC on 12 November is 00:30 in Montréal on the 12th.
    const status = at('2026-11-12T05:30');
    expect(status.today.dhuhr.toISOString().slice(0, 10)).toBe('2026-11-12');
  });

  it('shows Fajr, not Isha, before sunrise where twilight lasts all night', () => {
    // Brussels in June with the "middle of the night" rule: Isha and the next Fajr fall in
    // the same minute, a few stray milliseconds apart in either order.
    const BRUSSELS = { lat: 50.8503, lng: 4.3517 };
    for (const method of ['mwl', 'isna', 'egypt', 'france_18'] as const) {
      const settings: PrayerSettings = { method, madhab: 'shafi', highLatitudeRule: 'middle' };
      for (let day = 1; day <= 30; day++) {
        const times = computeDayTimes(BRUSSELS, new Date(2027, 5, day, 12), settings)!;
        const beforeSunrise = new Date(times.sunrise.getTime() - 3_600_000);
        const status = getPrayerStatus(BRUSSELS, beforeSunrise, settings)!;
        expect(`${method} ${day} June: ${status.current?.name}`).toBe(
          `${method} ${day} June: fajr`,
        );
        expect(status.current?.end.getTime()).toBe(times.sunrise.getTime());
        expect(status.next.name).toBe('dhuhr');

        // And through the evening before: Maghrib, then (possibly for no time at all) Isha,
        // then Fajr — never back to an earlier prayer.
        const seen: string[] = [];
        for (let m = -30; m <= 420; m += 2) {
          const at = new Date(times.maghrib.getTime() + m * 60_000);
          const name = getPrayerStatus(BRUSSELS, at, settings)!.current?.name ?? 'none';
          if (seen[seen.length - 1] !== name) seen.push(name);
        }
        expect(['asr,maghrib,isha,fajr', 'asr,maghrib,fajr']).toContain(seen.join(','));
      }
    }
  });

  it('returns null when times cannot be computed', () => {
    expect(getPrayerStatus({ lat: Number.NaN, lng: 0 }, new Date(), ISNA)).toBeNull();
    expect(getPrayerStatus(MONTREAL, new Date('nope'), ISNA)).toBeNull();
  });
});

describe('reachability', () => {
  it('classifies by the spare time left after walking and praying', () => {
    expect(reachability(5, 60)).toBe('comfortable');
    expect(reachability(15, 30)).toBe('tight');
    expect(reachability(25, 30)).toBe('too_far');
    expect(reachability(0, 10)).toBe('tight');
    expect(reachability(0, 9)).toBe('too_far');
  });
});

describe('qiblaBearing', () => {
  it('points north-east from Montréal and south-east from Paris', () => {
    expect(qiblaBearing(MONTREAL)).toBeCloseTo(58.7, 0);
    expect(qiblaBearing(PARIS)).toBeCloseTo(119.2, 0);
  });
});

describe('methods', () => {
  it('picks regional defaults and falls back to the Muslim World League', () => {
    expect(defaultMethodForRegion('CA')).toBe('isna');
    expect(defaultMethodForRegion('fr')).toBe('france_12');
    expect(defaultMethodForRegion('TR')).toBe('turkey');
    expect(defaultMethodForRegion('BE')).toBe('mwl');
    expect(defaultMethodForRegion(null)).toBe('mwl');
  });

  it('returns a fresh parameter object each time', () => {
    for (const method of CALC_METHODS) {
      expect(parametersFor(method)).not.toBe(parametersFor(method));
      expect(isCalcMethodId(method)).toBe(true);
    }
    expect(isCalcMethodId('nope')).toBe(false);
  });
});

describe('isFriday', () => {
  it('recognises Friday', () => {
    expect(isFriday(new Date(2026, 10, 13, 12))).toBe(true);
    expect(isFriday(new Date(2026, 10, 11, 12))).toBe(false);
  });
});

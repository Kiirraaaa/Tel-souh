import {
  defaultDistanceUnit,
  formatClock,
  formatCountdown,
  formatDistance,
  formatDuration,
  relativeAge,
} from './format';
import { en } from './locales/en';
import { fr } from './locales/fr';
import { resolveLanguage, translate } from './translate';

function leaves(node: unknown, prefix = ''): Record<string, string> {
  if (typeof node === 'string') return { [prefix]: node };
  return Object.entries(node as Record<string, unknown>).reduce(
    (all, [key, value]) => ({ ...all, ...leaves(value, prefix ? `${prefix}.${key}` : key) }),
    {} as Record<string, string>,
  );
}

const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort().join(',');

describe('dictionaries', () => {
  const french = leaves(fr);
  const english = leaves(en);

  it('have exactly the same keys', () => {
    expect(Object.keys(english).sort()).toEqual(Object.keys(french).sort());
  });

  it('use the same placeholders in both languages', () => {
    for (const [key, text] of Object.entries(french)) {
      expect(`${key}: ${placeholders(english[key])}`).toBe(`${key}: ${placeholders(text)}`);
    }
  });

  it('have no empty text and give every plural both forms', () => {
    for (const dictionary of [french, english]) {
      for (const [key, text] of Object.entries(dictionary)) {
        expect(`${key}=${text.trim().length > 0}`).toBe(`${key}=true`);
        if (key.endsWith('_one'))
          expect(dictionary).toHaveProperty([key.replace(/_one$/, '_other')]);
      }
    }
  });
});

describe('translate', () => {
  it('looks up keys and fills placeholders', () => {
    expect(translate('fr', 'tabs.map')).toBe('Carte');
    expect(translate('en', 'tabs.map')).toBe('Map');
    expect(translate('fr', 'prayer.remaining', { duration: '8 min' })).toBe('reste 8 min');
    expect(translate('fr', 'prayer.remaining')).toBe('reste {duration}');
  });

  it('follows each language plural rule', () => {
    expect(translate('fr', 'trust.confirmations', { count: 0 })).toBe('0 personne a prié ici');
    expect(translate('fr', 'trust.confirmations', { count: 1 })).toBe('1 personne a prié ici');
    expect(translate('fr', 'trust.confirmations', { count: 2 })).toBe('2 personnes ont prié ici');
    expect(translate('en', 'trust.confirmations', { count: 0 })).toBe('0 people prayed here');
    expect(translate('en', 'trust.confirmations', { count: 1 })).toBe('1 person prayed here');
  });

  it('returns the key itself when a translation is missing', () => {
    // @ts-expect-error — deliberately unknown key.
    expect(translate('fr', 'nope.missing')).toBe('nope.missing');
  });

  it('picks the app language from the device preferences', () => {
    expect(resolveLanguage(['en-CA', 'fr-CA'])).toBe('en');
    expect(resolveLanguage(['ar-MA', 'fr-FR'])).toBe('fr');
    expect(resolveLanguage(['de-DE'])).toBe('fr');
    expect(resolveLanguage([null, undefined, 'FR_ca'])).toBe('fr');
    expect(resolveLanguage([])).toBe('fr');
  });
});

describe('formatting', () => {
  it('formats clock times', () => {
    expect(formatClock(new Date(2026, 10, 11, 13, 5), true)).toBe('13:05');
    expect(formatClock(new Date(2026, 10, 11, 13, 5), false)).toBe('1:05 PM');
    expect(formatClock(new Date(2026, 10, 11, 0, 7), false)).toBe('12:07 AM');
    expect(formatClock(new Date(2026, 10, 11, 12, 0), false)).toBe('12:00 PM');
    expect(formatClock(new Date(2026, 10, 11, 6, 9), true)).toBe('06:09');
  });

  it('formats durations and countdowns', () => {
    expect(formatDuration(8.4)).toBe('8 min');
    expect(formatDuration(65)).toBe('1 h 05');
    expect(formatDuration(120)).toBe('2 h');
    expect(formatDuration(-5)).toBe('0 min');
    expect(formatCountdown(309)).toBe('05:09');
    expect(formatCountdown(3909)).toBe('1:05:09');
    expect(formatCountdown(-1)).toBe('00:00');
  });

  it('formats distances in each unit and language', () => {
    expect(formatDistance(348, 'km', 'fr')).toBe('350 m');
    expect(formatDistance(3, 'km', 'fr')).toBe('10 m');
    expect(formatDistance(1240, 'km', 'fr')).toBe('1,2 km');
    expect(formatDistance(1240, 'km', 'en')).toBe('1.2 km');
    expect(formatDistance(12400, 'km', 'fr')).toBe('12 km');
    expect(formatDistance(150, 'mi', 'en')).toBe('490 ft');
    expect(formatDistance(1609.344, 'mi', 'en')).toBe('1.0 mi');
    expect(defaultDistanceUnit('US')).toBe('mi');
    expect(defaultDistanceUnit('CA')).toBe('km');
    expect(defaultDistanceUnit(null)).toBe('km');
  });

  it('describes how long ago something happened', () => {
    const now = new Date('2026-11-11T12:00:00Z');
    expect(relativeAge('2026-11-11T08:00:00Z', now)).toEqual({ unit: 'today' });
    expect(relativeAge('2026-11-08T12:00:00Z', now)).toEqual({ unit: 'days', count: 3 });
    expect(relativeAge('2026-10-21T12:00:00Z', now)).toEqual({ unit: 'weeks', count: 3 });
    expect(relativeAge('2026-07-11T12:00:00Z', now)).toEqual({ unit: 'months', count: 4 });
    expect(relativeAge('2024-11-01T12:00:00Z', now)).toEqual({ unit: 'years', count: 2 });
    expect(relativeAge('2026-12-25T12:00:00Z', now)).toEqual({ unit: 'today' });
    expect(relativeAge('not a date', now)).toBeNull();
  });
});

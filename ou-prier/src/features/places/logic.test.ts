import {
  NO_FILTER,
  filterPlaces,
  isFilterActive,
  mergePlaces,
  normalizeName,
  trustLevel,
  visitFollowUp,
  withDistance,
} from './logic';
import { normalizePlaceInput, validatePlaceInput, type Place } from './types';

const place = (overrides: Partial<Place>): Place => ({
  id: 'c:1',
  source: 'community',
  name: 'Lieu',
  category: 'shop',
  lat: 45.5,
  lng: -73.57,
  address: null,
  notes: null,
  hours: null,
  amenities: [],
  ownerConsent: false,
  confirmations: 0,
  lastConfirmedAt: null,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  mine: false,
  confirmedByMe: false,
  reportedByMe: false,
  hidden: false,
  website: null,
  osmUrl: null,
  ...overrides,
});

const NOW = new Date('2026-11-11T12:00:00Z');

describe('trustLevel', () => {
  it('labels sources that are not community-rated', () => {
    expect(trustLevel(place({ id: 'osm:node/1', source: 'osm' }), NOW)).toBe('reference');
    expect(trustLevel(place({ id: 'd:1', source: 'device' }), NOW)).toBe('personal');
  });

  it('needs two confirmations to be trusted', () => {
    expect(trustLevel(place({ confirmations: 0 }), NOW)).toBe('new');
    expect(
      trustLevel(place({ confirmations: 1, lastConfirmedAt: '2026-11-10T00:00:00Z' }), NOW),
    ).toBe('new');
    expect(
      trustLevel(place({ confirmations: 2, lastConfirmedAt: '2026-11-10T00:00:00Z' }), NOW),
    ).toBe('confirmed');
  });

  it('says so when a place was taken off the map, whatever else is true of it', () => {
    expect(
      trustLevel(
        place({ hidden: true, confirmations: 5, lastConfirmedAt: '2026-11-10T00:00:00Z' }),
        NOW,
      ),
    ).toBe('hidden');
    expect(trustLevel(place({ hidden: true, createdAt: '2020-01-01T00:00:00Z' }), NOW)).toBe(
      'hidden',
    );
  });

  it('turns stale after six months without a sign of life', () => {
    expect(
      trustLevel(place({ confirmations: 5, lastConfirmedAt: '2026-03-01T00:00:00Z' }), NOW),
    ).toBe('stale');
    expect(
      trustLevel(
        place({
          confirmations: 0,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        }),
        NOW,
      ),
    ).toBe('stale');
    // A recent confirmation revives an old place.
    expect(
      trustLevel(
        place({
          confirmations: 2,
          createdAt: '2025-01-01T00:00:00Z',
          lastConfirmedAt: '2026-10-01T00:00:00Z',
        }),
        NOW,
      ),
    ).toBe('confirmed');
  });

  it('does not crash on missing dates', () => {
    expect(trustLevel(place({ createdAt: null, updatedAt: null }), NOW)).toBe('new');
  });
});

describe('normalizeName', () => {
  it('ignores case, accents and punctuation', () => {
    expect(normalizeName('Mosquée  Al-Rawdah !')).toBe('mosquee al rawdah');
    expect(normalizeName('مسجد النور')).toBe('مسجد النور');
    expect(normalizeName('  ')).toBe('');
  });
});

describe('mergePlaces', () => {
  const osmMosque = place({
    id: 'osm:way/1',
    source: 'osm',
    category: 'mosque',
    name: 'Mosquée Al Rawdah',
  });

  const twin = (overrides: Partial<Place> = {}) =>
    place({
      id: 'c:9',
      category: 'mosque',
      name: 'Centre islamique',
      lat: 45.50005,
      lng: -73.57005,
      ...overrides,
    });

  it("shows the person's own place instead of the OSM entry it describes", () => {
    expect(mergePlaces([osmMosque], [twin({ mine: true })]).map((p) => p.id)).toEqual(['c:9']);
  });

  it("never lets someone else's contribution replace an OSM entry", () => {
    // Anyone can publish "FERMÉE DÉFINITIVEMENT" on top of a mosque: the real entry stays.
    const hostile = twin({ name: 'FERMÉE DÉFINITIVEMENT' });
    expect(mergePlaces([osmMosque], [hostile]).map((p) => p.id)).toEqual(['c:9', 'osm:way/1']);
    // Even once it has collected confirmations, which cost nothing to fake.
    const confirmed = twin({ confirmations: 5, lastConfirmedAt: '2026-11-10T00:00:00Z' });
    expect(mergePlaces([osmMosque], [confirmed]).map((p) => p.id)).toEqual(['c:9', 'osm:way/1']);
    // A place the person reported is filtered out later; the mosque must still be there.
    const reported = twin({ reportedByMe: true });
    expect(filterPlaces(mergePlaces([osmMosque], [reported]), NO_FILTER).map((p) => p.id)).toEqual([
      'osm:way/1',
    ]);
    expect(
      filterPlaces(mergePlaces([osmMosque], [hostile]), NO_FILTER, ['c:9']).map((p) => p.id),
    ).toEqual(['osm:way/1']);
  });

  it('does not list a place hidden by moderation, nor let it replace the OSM entry', () => {
    const hiddenTwin = place({
      id: 'c:9',
      category: 'mosque',
      name: 'Centre islamique',
      lat: 45.50005,
      lng: -73.57005,
      mine: true,
      hidden: true,
    });
    expect(mergePlaces([osmMosque], [hiddenTwin]).map((p) => p.id)).toEqual(['osm:way/1']);
    expect(mergePlaces([], [hiddenTwin])).toEqual([]);
  });

  it('needs the same name for places that are not both places of worship', () => {
    const osmRoom = place({
      id: 'osm:node/2',
      source: 'osm',
      category: 'multifaith',
      name: 'Salle de recueillement',
    });
    const ids = (mine: Place) =>
      mergePlaces([osmRoom], [mine])
        .map((p) => p.id)
        .sort();
    const sameName = place({
      id: 'c:3',
      category: 'health',
      name: 'salle de  Recueillement',
      mine: true,
    });
    expect(ids(sameName)).toEqual(['c:3']);
    // A name that merely contains, or is contained in, the other is another place.
    const longer = place({
      id: 'c:4',
      category: 'restaurant',
      name: 'Café Salle de Recueillement du Centre',
      mine: true,
    });
    expect(ids(longer)).toEqual(['c:4', 'osm:node/2']);
    const shop = place({ id: 'c:5', category: 'shop', name: 'Al', mine: true });
    expect(
      mergePlaces([osmMosque], [shop])
        .map((p) => p.id)
        .sort(),
    ).toEqual(['c:5', 'osm:way/1']);
  });

  it('keeps both when they are far apart', () => {
    const far = place({ id: 'c:5', category: 'mosque', name: 'Mosquée Al Rawdah', lat: 45.51 });
    expect(mergePlaces([osmMosque], [far])).toHaveLength(2);
  });

  it('removes repeated ids', () => {
    expect(mergePlaces([osmMosque, osmMosque], [])).toHaveLength(1);
  });
});

describe('filterPlaces', () => {
  const places = [
    place({
      id: 'osm:node/1',
      source: 'osm',
      category: 'mosque',
      amenities: ['women_space', 'wudu'],
    }),
    place({ id: 'c:1', category: 'shop', amenities: ['wudu'] }),
    place({ id: 'c:2', category: 'restaurant', amenities: [] }),
    place({ id: 'c:3', category: 'multifaith', amenities: ['women_space'] }),
  ];

  it('returns everything without a filter', () => {
    expect(filterPlaces(places, NO_FILTER)).toHaveLength(4);
    expect(isFilterActive(NO_FILTER)).toBe(false);
  });

  it('filters by group', () => {
    expect(filterPlaces(places, { group: 'mosques', amenities: [] }).map((p) => p.id)).toEqual([
      'osm:node/1',
      'c:3',
    ]);
    expect(filterPlaces(places, { group: 'others', amenities: [] }).map((p) => p.id)).toEqual([
      'c:1',
      'c:2',
    ]);
  });

  it('requires every selected amenity', () => {
    const filter = { group: 'all' as const, amenities: ['women_space' as const, 'wudu' as const] };
    expect(filterPlaces(places, filter).map((p) => p.id)).toEqual(['osm:node/1']);
    expect(isFilterActive(filter)).toBe(true);
  });

  it('drops places the user hid or reported', () => {
    const withReported = [...places, place({ id: 'c:7', reportedByMe: true })];
    expect(filterPlaces(withReported, NO_FILTER, ['c:1']).map((p) => p.id)).toEqual([
      'osm:node/1',
      'c:2',
      'c:3',
    ]);
  });
});

describe('withDistance', () => {
  const near = place({ id: 'c:near', lat: 45.501, lng: -73.57 });
  const far = place({ id: 'c:far', lat: 45.52, lng: -73.57 });

  it('sorts nearest first and estimates the walk', () => {
    const result = withDistance([far, near], { lat: 45.5, lng: -73.57 }, 4.8);
    expect(result.map((entry) => entry.place.id)).toEqual(['c:near', 'c:far']);
    expect(result[0].meters).toBeCloseTo(111, -1);
    // 111 m × 1.3 detour ÷ 80 m/min ≈ 1.8 minutes.
    expect(result[0].walkMinutes).toBeCloseTo(1.8, 1);
  });

  it('keeps the order and returns nulls without a position', () => {
    const result = withDistance([far, near], null, 4.8);
    expect(result.map((entry) => entry.place.id)).toEqual(['c:far', 'c:near']);
    expect(result[0]).toMatchObject({ meters: null, walkMinutes: null });
  });
});

describe('place input validation', () => {
  const base = {
    name: 'Café',
    category: 'restaurant' as const,
    lat: 45.5,
    lng: -73.5,
    amenities: [],
    ownerConsent: false,
  };

  it('accepts a minimal valid place', () => {
    expect(validatePlaceInput(base)).toEqual({});
  });

  it('reports each problem with its field', () => {
    expect(validatePlaceInput({ ...base, name: '' })).toEqual({ name: 'required' });
    expect(validatePlaceInput({ ...base, name: 'A' })).toEqual({ name: 'too_short' });
    expect(validatePlaceInput({ ...base, name: 'x'.repeat(81) })).toEqual({ name: 'too_long' });
    expect(validatePlaceInput({ ...base, lat: Number.NaN })).toEqual({ location: 'invalid' });
    expect(validatePlaceInput({ ...base, lng: 181 })).toEqual({ location: 'invalid' });
    expect(validatePlaceInput({ ...base, address: 'x'.repeat(161) })).toEqual({
      address: 'too_long',
    });
    expect(validatePlaceInput({ ...base, hours: 'x'.repeat(121) })).toEqual({ hours: 'too_long' });
    // @ts-expect-error — an unknown category must be rejected at runtime too.
    expect(validatePlaceInput({ ...base, category: 'castle' })).toEqual({ category: 'required' });
  });

  it('removes invisible and text-reordering characters', () => {
    const rlo = String.fromCharCode(0x202e);
    const zeroWidth = String.fromCharCode(0x200b);
    const mark = String.fromCharCode(0x200f);
    const cleaned = normalizePlaceInput({
      name: `Caf${rlo}é ${zeroWidth}Atlas${String.fromCharCode(0xfeff)}`,
      category: 'restaurant',
      lat: 45.5,
      lng: -73.57,
      notes: `${zeroWidth} Au fond.${rlo}`,
      amenities: [],
      ownerConsent: false,
    });
    expect(cleaned.name).toBe('Café Atlas');
    expect(cleaned.notes).toBe('Au fond.');
    // A name made only of such characters is an empty name.
    const blank = normalizePlaceInput({ ...cleaned, name: `${zeroWidth}${zeroWidth}${mark}` });
    expect(validatePlaceInput(blank).name).toBe('required');
    // Letters of right-to-left scripts are untouched.
    expect(normalizePlaceInput({ ...cleaned, name: `مسجد${mark} السلام` }).name).toBe(
      'مسجد السلام',
    );
  });

  it('normalizes text and amenities', () => {
    const normalized = normalizePlaceInput({
      ...base,
      name: '  Café   de  la Paix ',
      address: '   ',
      notes: '  ligne 1\n\nligne 2  ',
      amenities: ['parking', 'wudu', 'parking'],
    });
    expect(normalized.name).toBe('Café de la Paix');
    expect(normalized.address).toBeNull();
    expect(normalized.notes).toBe('ligne 1\n\nligne 2');
    expect(normalized.amenities).toEqual(['wudu', 'parking']);
  });
});

describe('visitFollowUp', () => {
  const shared = 'c:11111111-1111-4111-8111-111111111111';

  it('records a "yes" where a confirmation exists', () => {
    expect(visitFollowUp(shared, true)).toBe('confirm');
    expect(visitFollowUp('d:abc', true)).toBe('confirm');
    // OpenStreetMap places carry no confirmations.
    expect(visitFollowUp('osm:node/1', true)).toBe('none');
  });

  it('offers to report after a "no" only where a report can be sent', () => {
    expect(visitFollowUp(shared, false)).toBe('report');
    // A place kept on the phone, or a mosque from OpenStreetMap, cannot be reported.
    expect(visitFollowUp('d:abc', false)).toBe('none');
    expect(visitFollowUp('osm:node/1', false)).toBe('none');
    expect(visitFollowUp('garbage', false)).toBe('none');
  });
});

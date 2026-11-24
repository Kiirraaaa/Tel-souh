import { DEFAULT_SETTINGS, sanitizeSettings } from './settings';

describe('sanitizeSettings', () => {
  it('falls back to the defaults for anything that is not a settings object', () => {
    for (const raw of [null, undefined, 'x', 42, [], true]) {
      expect(sanitizeSettings(raw)).toEqual(DEFAULT_SETTINGS);
    }
  });

  it('keeps valid values and replaces invalid ones field by field', () => {
    const cleaned = sanitizeSettings({
      theme: 'dark',
      language: 'klingon',
      walkingSpeedKmh: 'fast',
      onboardingDone: true,
      hiddenPlaceIds: ['c:1', 7, null],
      unknownField: 'ignored',
    });
    expect(cleaned.theme).toBe('dark');
    expect(cleaned.language).toBe(DEFAULT_SETTINGS.language);
    expect(cleaned.walkingSpeedKmh).toBe(DEFAULT_SETTINGS.walkingSpeedKmh);
    expect(cleaned.onboardingDone).toBe(true);
    expect(cleaned.hiddenPlaceIds).toEqual(['c:1']);
    expect(cleaned).not.toHaveProperty('unknownField');
  });

  it('keeps a city chosen by hand, with the moment it was chosen', () => {
    const city = { lat: 48.8566, lng: 2.3522, label: 'Paris, Île-de-France' };
    expect(sanitizeSettings({ manualLocation: city }).manualLocation).toEqual(city);
    expect(
      sanitizeSettings({ manualLocation: { ...city, chosenAt: 1_800_000_000_000 } }).manualLocation,
    ).toEqual({ ...city, chosenAt: 1_800_000_000_000 });
    // A damaged timestamp is dropped; the city itself is kept.
    expect(
      sanitizeSettings({ manualLocation: { ...city, chosenAt: 'yesterday' } }).manualLocation,
    ).toEqual(city);
    // Impossible coordinates: no city at all.
    expect(sanitizeSettings({ manualLocation: { ...city, lat: 123 } }).manualLocation).toBeNull();
  });

  it('keeps a pending visit and the last map view only when they are usable', () => {
    const visit = { placeId: 'c:1', placeName: 'Café', at: '2026-11-11T12:00:00Z' };
    expect(sanitizeSettings({ pendingVisit: visit }).pendingVisit).toEqual(visit);
    expect(sanitizeSettings({ pendingVisit: { ...visit, at: 'soon' } }).pendingVisit).toBeNull();
    expect(sanitizeSettings({ lastView: { lat: 45.5, lng: -73.6, zoom: 99 } }).lastView).toEqual({
      lat: 45.5,
      lng: -73.6,
      zoom: 19,
    });
    expect(
      sanitizeSettings({ lastView: { lat: 45.5, lng: 'west', zoom: 12 } }).lastView,
    ).toBeNull();
  });

  it('keeps the haptics choice, on by default', () => {
    expect(DEFAULT_SETTINGS.haptics).toBe(true);
    expect(sanitizeSettings({}).haptics).toBe(true);
    expect(sanitizeSettings({ haptics: false }).haptics).toBe(false);
    expect(sanitizeSettings({ haptics: true }).haptics).toBe(true);
    // Anything that is not a boolean (an older app, a hand-edited value) falls back to on.
    for (const haptics of ['false', 0, null, {}]) {
      expect(sanitizeSettings({ haptics }).haptics).toBe(true);
    }
  });

  it('keeps the map choice, the system map by default', () => {
    expect(DEFAULT_SETTINGS.mapEngine).toBe('system');
    expect(sanitizeSettings({}).mapEngine).toBe('system');
    expect(sanitizeSettings({ mapEngine: 'osm' }).mapEngine).toBe('osm');
    expect(sanitizeSettings({ mapEngine: 'system' }).mapEngine).toBe('system');
    // An unknown stored value (a later version, a hand edit) becomes the default.
    for (const mapEngine of ['google', 'OSM', 1, null, {}]) {
      expect(sanitizeSettings({ mapEngine }).mapEngine).toBe('system');
    }
  });
});

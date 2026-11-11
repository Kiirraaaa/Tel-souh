import type { Place } from '@/features/places/types';

import { commandScript, parseMapEvent } from './bridge';
import { buildMapHtml, jsonForScript, tileImageSource } from './map-html';
import { markerKindForPlace, placesToMarkers } from './markers';
import { PAGE_SCRIPT } from './page-script';
import { getDefaultTiles } from './tiles';
import type { MapColors } from './types';

const COLORS: MapColors = {
  mosque: '#0E6B5C',
  prayerRoom: '#1D6FA5',
  community: '#B45309',
  mine: '#7C3AED',
  user: '#2563EB',
  selection: '#14231F',
  background: '#F6F5F0',
};

const html = (overrides: Partial<Parameters<typeof buildMapHtml>[0]> = {}) =>
  buildMapHtml({
    initialCenter: { lat: 45.5, lng: -73.57 },
    initialZoom: 14,
    tiles: getDefaultTiles(),
    colorScheme: 'light',
    colors: COLORS,
    interactive: true,
    pickMode: false,
    ...overrides,
  });

describe('buildMapHtml', () => {
  it('is one self-contained document with a strict content policy', () => {
    const page = html();
    expect(page.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(page).toContain("default-src 'none'");
    expect(page).toContain('img-src https://tile.openstreetmap.org data:');
    // Nothing is loaded by reference: no external script, stylesheet or font.
    expect(page).not.toMatch(/<script[^>]+src=/i);
    expect(page).not.toMatch(/<link\b/i);
    expect(page).not.toMatch(/@import|@font-face/i);
  });

  it('keeps hostile start-up values inside their script element', () => {
    const hostile = '</script><script>alert(1)</script>';
    const page = html({ tiles: { ...getDefaultTiles(), attribution: hostile }, lang: hostile });
    expect(page).not.toContain(hostile);
    expect(page).toContain('<html lang="fr">');
    // Exactly the four script elements the page is built from.
    expect(page.match(/<script>/g)).toHaveLength(4);
    expect(page.match(/<\/script>/g)).toHaveLength(4);
  });

  it('the page script can be inlined safely', () => {
    expect(PAGE_SCRIPT).not.toContain('`');
    expect(PAGE_SCRIPT).not.toContain('${');
    expect(PAGE_SCRIPT.toLowerCase()).not.toContain('</script');
    expect(PAGE_SCRIPT).not.toContain('<!--');
    // User-written names must never be assigned as HTML.
    expect(PAGE_SCRIPT).not.toMatch(/innerHTML|insertAdjacentHTML|document\.write/);
  });
});

describe('jsonForScript', () => {
  it('escapes everything that could end a script element or a JavaScript line', () => {
    const value = { a: '</script>', b: '<!--', c: 'x\u2028y\u2029z', d: '&amp;' };
    const text = jsonForScript(value);
    expect(text).not.toMatch(/[<>&\u2028\u2029]/);
    expect(JSON.parse(text)).toEqual(value);
  });
});

describe('tileImageSource', () => {
  it('allows only the tile server', () => {
    expect(tileImageSource('https://tile.openstreetmap.org/{z}/{x}/{y}.png')).toBe(
      'https://tile.openstreetmap.org',
    );
    expect(
      tileImageSource(
        'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=abc',
      ),
    ).toBe('https://*.basemaps.cartocdn.com');
    expect(tileImageSource('https://api.maptiler.com:8443/maps/streets/{z}/{x}/{y}.png')).toBe(
      'https://api.maptiler.com:8443',
    );
  });

  it('falls back to any https host for templates it does not understand', () => {
    expect(tileImageSource('http://insecure.example/{z}/{x}/{y}.png')).toBe('https:');
    expect(tileImageSource('https://bad host/{z}')).toBe('https:');
    expect(tileImageSource("https://x.example';script-src *;/{z}")).toBe('https:');
    expect(tileImageSource('')).toBe('https:');
  });
});

describe('markers', () => {
  const base = { mine: false, category: 'shop' } as Pick<Place, 'mine' | 'category'>;

  it('chooses the pin from ownership first, then the kind of place', () => {
    expect(markerKindForPlace({ ...base, category: 'mosque' })).toBe('mosque');
    expect(markerKindForPlace({ ...base, category: 'prayer_room' })).toBe('prayer_room');
    expect(markerKindForPlace({ ...base, category: 'multifaith' })).toBe('prayer_room');
    expect(markerKindForPlace({ ...base, category: 'restaurant' })).toBe('community');
    expect(markerKindForPlace({ mine: true, category: 'mosque' })).toBe('mine');
  });

  it('omits the label of unnamed places', () => {
    const places = [
      { id: 'osm:node/1', lat: 1, lng: 2, name: ' Mosquée ', mine: false, category: 'mosque' },
      { id: 'osm:node/2', lat: 3, lng: 4, name: '  ', mine: false, category: 'mosque' },
    ] as Place[];
    expect(placesToMarkers(places)).toEqual([
      { id: 'osm:node/1', lat: 1, lng: 2, kind: 'mosque', label: 'Mosquée' },
      { id: 'osm:node/2', lat: 3, lng: 4, kind: 'mosque' },
    ]);
  });
});

describe('bridge', () => {
  const region = {
    center: { lat: 45.5, lng: -73.5 },
    zoom: 14,
    bounds: { south: 45, north: 46, west: -74, east: -73 },
  };

  it('accepts well-formed events, as objects or JSON text', () => {
    expect(parseMapEvent({ type: 'ready' })).toEqual({ type: 'ready' });
    expect(parseMapEvent(JSON.stringify({ type: 'regionChange', region }))).toEqual({
      type: 'regionChange',
      region,
    });
    expect(parseMapEvent({ type: 'markerPress', id: 'c:1', extra: 'ignored' })).toEqual({
      type: 'markerPress',
      id: 'c:1',
    });
    expect(parseMapEvent({ type: 'longPress', position: { lat: 1, lng: 2 } })).toEqual({
      type: 'longPress',
      position: { lat: 1, lng: 2 },
    });
    expect(parseMapEvent({ type: 'error', message: 'tiles' })).toEqual({
      type: 'error',
      message: 'tiles',
    });
  });

  it('rejects anything else', () => {
    for (const bad of [
      null,
      undefined,
      42,
      'not json',
      '[]',
      {},
      { type: 'unknown' },
      { type: 'markerPress' },
      { type: 'markerPress', id: 7 },
      { type: 'mapPress', position: { lat: 91, lng: 0 } },
      { type: 'regionChange' },
      { type: 'regionChange', region: { ...region, zoom: 'x' } },
      { type: 'regionChange', region: { ...region, center: { lat: Number.NaN, lng: 0 } } },
      { type: 'regionChange', region: { ...region, bounds: { south: 1 } } },
    ]) {
      expect(parseMapEvent(bad)).toBeNull();
    }
  });

  it('builds an injectable script that cannot be broken by a place name', () => {
    const script = commandScript({
      type: 'setMarkers',
      markers: [
        { id: 'c:1', lat: 1, lng: 2, kind: 'community', label: '");alert(1);//\u2028</script>' },
      ],
    });
    expect(script).not.toMatch(/[\u2028\u2029]/);
    expect(script.endsWith('true;')).toBe(true);
    // Evaluating it delivers the exact command, and nothing else runs.
    const received: unknown[] = [];
    const sandbox = {
      __ouPrierMap: { receive: (command: unknown) => received.push(command) },
      alert: () => received.push('ALERT'),
    };
    new Function('window', 'alert', script)(sandbox, sandbox.alert);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ type: 'setMarkers' });
  });
});

describe('getDefaultTiles', () => {
  it('defaults to OpenStreetMap with its attribution', () => {
    const tiles = getDefaultTiles();
    expect(tiles.urlTemplate).toBe('https://tile.openstreetmap.org/{z}/{x}/{y}.png');
    expect(tiles.attribution).toContain('openstreetmap.org/copyright');
    expect(tiles.maxZoom).toBe(19);
  });
});

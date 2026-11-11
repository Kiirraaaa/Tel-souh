import { PlaceError } from '../types';
import {
  buildOverpassQuery,
  fetchOverpass,
  resetOverpassCoolDowns,
  type OverpassElement,
} from './overpass';
import { parseOverpassElements } from './parse';
import {
  CELL_DEG,
  MAX_CELLS_PER_VIEW,
  MAX_STORED_CELLS,
  OsmPlaceSource,
  cellBounds,
  cellRectsForBounds,
  isViewTooLarge,
  type OsmStore,
} from './source';

/* ------------------------------------------------------------------------------------------ */
/* Fixtures                                                                                    */
/* ------------------------------------------------------------------------------------------ */

const worship = (extra: Record<string, string> = {}) => ({
  amenity: 'place_of_worship',
  religion: 'muslim',
  ...extra,
});

/** A hand-written sample shaped like a real Overpass answer for downtown Montréal. */
const MONTREAL_ELEMENTS: unknown[] = [
  {
    type: 'node',
    id: 101,
    lat: 45.5012,
    lon: -73.5701,
    tags: worship({
      name: 'Mosquée Al-Omah Al-Islamiah',
      'name:en': 'Al-Omah Al-Islamiah Mosque',
      'addr:housenumber': '1245',
      'addr:street': 'Rue Saint-Dominique',
      'addr:city': 'Montréal',
      wheelchair: 'yes',
      website: 'https://example.org/alomah',
      opening_hours: 'Mo-Su 05:00-22:00',
    }),
  },
  // The same mosque mapped a second time as its building, with fewer details.
  {
    type: 'way',
    id: 202,
    center: { lat: 45.50125, lon: -73.57015 },
    nodes: [1, 2, 3, 1],
    tags: worship({ name: 'Mosquee Al Omah al-Islamiah', building: 'yes' }),
  },
  {
    type: 'node',
    id: 103,
    lat: 45.5088,
    lon: -73.5617,
    tags: worship({ place_of_worship: 'musalla', name: 'Musalla du Centre' }),
  },
  {
    type: 'relation',
    id: 304,
    center: { lat: 45.4955, lon: -73.5779 },
    tags: {
      amenity: 'place_of_worship',
      religion: 'multifaith',
      name: 'Espace de recueillement',
      'name:fr': 'Espace de recueillement',
      level: '2',
    },
  },
  {
    type: 'node',
    id: 105,
    lat: 45.503,
    lon: -73.56,
    tags: worship({ religion: 'christian;muslim' }),
  },
  // Out of use, private or malformed: all of these must be ignored.
  {
    type: 'node',
    id: 106,
    lat: 45.5,
    lon: -73.57,
    tags: worship({ name: 'Ancienne mosquée', 'disused:amenity': 'place_of_worship' }),
  },
  {
    type: 'node',
    id: 107,
    lat: 45.5,
    lon: -73.57,
    tags: worship({ name: 'Privée', access: 'private' }),
  },
  {
    type: 'node',
    id: 108,
    lat: 45.5,
    lon: -73.57,
    tags: { amenity: 'cafe', name: 'Pas un lieu de culte' },
  },
  { type: 'way', id: 109, tags: worship({ name: 'Sans coordonnées' }) },
  { type: 'node', id: 110, lat: 'x', lon: 2, tags: worship() },
  { type: 'area', id: 111, lat: 45.5, lon: -73.57, tags: worship() },
  { type: 'node', id: -5, lat: 45.5, lon: -73.57, tags: worship() },
  null,
  'junk',
];

function memoryStore(): OsmStore & { data: Map<string, unknown>; writes: number } {
  const store = {
    data: new Map<string, unknown>(),
    writes: 0,
    read: async <T>(name: string, fallback: T) =>
      store.data.has(name) ? (JSON.parse(JSON.stringify(store.data.get(name))) as T) : fallback,
    write: async (name: string, value: unknown) => {
      store.writes += 1;
      store.data.set(name, JSON.parse(JSON.stringify(value)));
      return true;
    },
    remove: async (name: string) => {
      store.data.delete(name);
    },
  };
  return store;
}

const DOWNTOWN = { south: 45.49, north: 45.515, west: -73.59, east: -73.55 };
const DAY = 86_400_000;

/* ------------------------------------------------------------------------------------------ */
/* Query + HTTP client                                                                         */
/* ------------------------------------------------------------------------------------------ */

describe('buildOverpassQuery', () => {
  it('asks for Muslim and multi-faith places of worship in the box, bounded in time and size', () => {
    const query = buildOverpassQuery(DOWNTOWN);
    expect(query).toContain('[bbox:45.49000,-73.59000,45.51500,-73.55000]');
    expect(query).toContain('[out:json]');
    expect(query).toMatch(/\[timeout:\d+\]/);
    expect(query).toMatch(/\[maxsize:\d+\]/);
    expect(query).toContain('nwr["amenity"="place_of_worship"]');
    expect(query).toContain('muslim|multifaith');
    expect(query).toContain('out center');
  });

  it('accepts the religion as part of a semicolon list', () => {
    const pattern = /\["religion"~"([^"]+)"\]/.exec(buildOverpassQuery(DOWNTOWN))![1];
    const matches = (value: string) => new RegExp(pattern).test(value);
    expect(matches('muslim')).toBe(true);
    expect(matches('christian;muslim')).toBe(true);
    expect(matches('multifaith')).toBe(true);
    expect(matches('christian; muslim ;jewish')).toBe(true);
    expect(matches('christian')).toBe(false);
    expect(matches('nonmuslim')).toBe(false);
  });
});

type Reply = { status?: number; body?: unknown; throws?: boolean; hang?: boolean };

function fakeFetch(replies: Record<string, Reply>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const reply = replies[url] ?? { throws: true };
    if (reply.hang) {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
    if (reply.throws) throw new TypeError('Network request failed');
    const status = reply.status ?? 200;
    return { ok: status >= 200 && status < 300, status, json: async () => reply.body };
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const A = 'https://a.example/api';
const B = 'https://b.example/api';
const NOW = Date.parse('2026-11-11T12:00:00Z');
const okBody = (elements: unknown[], base = '2026-11-11T11:00:00Z') => ({
  osm3s: { timestamp_osm_base: base },
  elements,
});

describe('fetchOverpass', () => {
  beforeEach(() => resetOverpassCoolDowns());
  const run = (replies: Record<string, Reply>, extra: Parameters<typeof fetchOverpass>[1] = {}) => {
    const { impl, calls } = fakeFetch(replies);
    return {
      calls,
      promise: fetchOverpass('Q', { endpoints: [A, B], fetchImpl: impl, now: () => NOW, ...extra }),
    };
  };

  it('posts the query form-encoded and returns the elements', async () => {
    const { calls, promise } = run({ [A]: { body: okBody([{ type: 'node', id: 1 }]) } });
    await expect(promise).resolves.toEqual([{ type: 'node', id: 1 }]);
    expect(calls).toHaveLength(1);
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.body).toBe('data=Q');
    expect((calls[0].init.headers as Record<string, string>)['Content-Type']).toContain(
      'application/x-www-form-urlencoded',
    );
  });

  it('falls back to the next endpoint on a network error, 5xx, 406 or 429', async () => {
    for (const first of [
      { throws: true },
      { status: 504 },
      { status: 406 },
      { status: 429 },
    ] as Reply[]) {
      resetOverpassCoolDowns();
      const { calls, promise } = run({ [A]: first, [B]: { body: okBody([]) } });
      await expect(promise).resolves.toEqual([]);
      expect(calls.map((call) => call.url)).toEqual([A, B]);
    }
  });

  it('treats an HTTP 200 carrying a "remark" as a failure', async () => {
    const { promise } = run({
      [A]: { body: { elements: [], remark: 'runtime error: Query timed out' } },
      [B]: { body: okBody([{ type: 'way', id: 2 }]) },
    });
    await expect(promise).resolves.toEqual([{ type: 'way', id: 2 }]);
  });

  it('prefers a current server over a lagging mirror, but uses the mirror if it is all there is', async () => {
    const old = okBody([{ type: 'node', id: 9 }], '2026-09-01T00:00:00Z');
    const preferred = run({ [A]: { body: old }, [B]: { body: okBody([{ type: 'node', id: 1 }]) } });
    await expect(preferred.promise).resolves.toEqual([{ type: 'node', id: 1 }]);

    resetOverpassCoolDowns();
    const lastResort = run({ [A]: { body: old }, [B]: { throws: true } });
    await expect(lastResort.promise).resolves.toEqual([{ type: 'node', id: 9 }]);
  });

  it('reports why nothing worked', async () => {
    await expect(
      run({ [A]: { throws: true }, [B]: { throws: true } }).promise,
    ).rejects.toMatchObject({ code: 'network' });
    resetOverpassCoolDowns();
    await expect(run({ [A]: { status: 429 }, [B]: { status: 429 } }).promise).rejects.toMatchObject(
      { code: 'rate_limited' },
    );
    resetOverpassCoolDowns();
    await expect(
      run({ [A]: { status: 500 }, [B]: { throws: true } }).promise,
    ).rejects.toMatchObject({ code: 'unavailable' });
    resetOverpassCoolDowns();
    await expect(
      run({ [A]: { body: 'not json object' }, [B]: { body: { elements: 'nope' } } }).promise,
    ).rejects.toBeInstanceOf(PlaceError);
  });

  it('leaves a failed endpoint alone for a while, then tries it again', async () => {
    let now = NOW;
    const { impl, calls } = fakeFetch({ [A]: { status: 504 }, [B]: { body: okBody([]) } });
    const options = { endpoints: [A, B], fetchImpl: impl, now: () => now };

    await fetchOverpass('Q', options);
    await fetchOverpass('Q', options);
    expect(calls.map((call) => call.url)).toEqual([A, B, B]);

    now += 11 * 60_000;
    await fetchOverpass('Q', options);
    expect(calls.map((call) => call.url)).toEqual([A, B, B, A, B]);
  });

  it('tries again as soon as the network is back after a request that never got through', async () => {
    // In a lift or the metro: both servers are unreachable, which says nothing about them.
    let now = NOW;
    const offline = fakeFetch({ [A]: { throws: true }, [B]: { throws: true } });
    await expect(
      fetchOverpass('Q', { endpoints: [A, B], fetchImpl: offline.impl, now: () => now }),
    ).rejects.toMatchObject({ code: 'network' });

    // "Retry" a few seconds later, back on the network.
    now += 15_000;
    const online = fakeFetch({ [A]: { body: okBody([{ type: 'node', id: 1 }]) } });
    await expect(
      fetchOverpass('Q', { endpoints: [A, B], fetchImpl: online.impl, now: () => now }),
    ).resolves.toEqual([{ type: 'node', id: 1 }]);
    expect(online.calls.map((call) => call.url)).toEqual([A]);
  });

  it('does not hammer an unreachable server within a few seconds', async () => {
    const offline = fakeFetch({ [A]: { throws: true }, [B]: { throws: true } });
    const options = { endpoints: [A, B], fetchImpl: offline.impl, now: () => NOW };
    await expect(fetchOverpass('Q', options)).rejects.toMatchObject({ code: 'network' });
    await expect(fetchOverpass('Q', options)).rejects.toMatchObject({ code: 'unavailable' });
    expect(offline.calls).toHaveLength(2);
  });

  it('leaves a server that was too slow alone for ten minutes, like one that answered badly', async () => {
    let now = NOW;
    const slow = fakeFetch({ [A]: { hang: true }, [B]: { body: okBody([]) } });
    const options = { endpoints: [A, B], fetchImpl: slow.impl, now: () => now, timeoutMs: 20 };
    await fetchOverpass('Q', options);
    now += 60_000;
    await fetchOverpass('Q', options);
    expect(slow.calls.map((call) => call.url)).toEqual([A, B, B]);
  });

  it('is unavailable without any request when every endpoint is cooling down', async () => {
    const { impl, calls } = fakeFetch({ [A]: { status: 500 }, [B]: { status: 500 } });
    const options = { endpoints: [A, B], fetchImpl: impl, now: () => NOW };
    await expect(fetchOverpass('Q', options)).rejects.toMatchObject({ code: 'unavailable' });
    await expect(fetchOverpass('Q', options)).rejects.toMatchObject({ code: 'unavailable' });
    expect(calls).toHaveLength(2);
  });

  it('gives up on a slow endpoint after the timeout', async () => {
    const { calls, promise } = run(
      { [A]: { hang: true }, [B]: { body: okBody([]) } },
      { timeoutMs: 20 },
    );
    await expect(promise).resolves.toEqual([]);
    expect(calls).toHaveLength(2);
  });

  it('stops when the caller aborts', async () => {
    const controller = new AbortController();
    const { calls, promise } = run(
      { [A]: { hang: true }, [B]: { body: okBody([]) } },
      { signal: controller.signal },
    );
    controller.abort();
    await expect(promise).rejects.toBeInstanceOf(PlaceError);
    expect(calls).toHaveLength(1);
  });
});

/* ------------------------------------------------------------------------------------------ */
/* Parser                                                                                      */
/* ------------------------------------------------------------------------------------------ */

describe('parseOverpassElements', () => {
  const records = parseOverpassElements(MONTREAL_ELEMENTS);
  const byRef = (ref: string) => records.find((record) => record.ref === ref);

  it('keeps usable places and drops out-of-use, private and malformed elements', () => {
    expect(records.map((record) => record.ref).sort()).toEqual([
      'node/101',
      'node/103',
      'node/105',
      'relation/304',
    ]);
  });

  it('merges a point and a building describing the same mosque, keeping the richer one', () => {
    expect(byRef('way/202')).toBeUndefined();
    expect(byRef('node/101')).toMatchObject({
      category: 'mosque',
      name: 'Mosquée Al-Omah Al-Islamiah',
      nameEn: 'Al-Omah Al-Islamiah Mosque',
      address: '1245 Rue Saint-Dominique, Montréal',
      hours: 'Mo-Su 05:00-22:00',
      website: 'https://example.org/alomah',
      amenities: ['wheelchair'],
    });
  });

  it('classifies musallas and shared rooms', () => {
    expect(byRef('node/103')!.category).toBe('prayer_room');
    expect(byRef('relation/304')).toMatchObject({
      category: 'multifaith',
      lat: 45.4955,
      lng: -73.5779,
    });
    expect(byRef('relation/304')!.nameFr).toBeUndefined();
    expect(byRef('node/105')).toMatchObject({ category: 'multifaith', name: '' });
  });

  it('only keeps plain web addresses', () => {
    const site = (website: string) =>
      parseOverpassElements([
        { type: 'node', id: 1, lat: 1, lon: 1, tags: worship({ website }) },
      ])[0].website;
    expect(site('example.org/mosquee')).toBe('https://example.org/mosquee');
    expect(site('http://example.org')).toBe('http://example.org');
    expect(site('javascript:alert(1)')).toBeUndefined();
    expect(site('https://example.org/"><script>')).toBeUndefined();
  });

  it('never throws on unexpected input', () => {
    expect(parseOverpassElements(null)).toEqual([]);
    expect(parseOverpassElements({ elements: [] })).toEqual([]);
    expect(parseOverpassElements([{ type: 'node', id: 1, lat: 1, lon: 1, tags: 'x' }])).toEqual([]);
  });
});

/* ------------------------------------------------------------------------------------------ */
/* Cells                                                                                       */
/* ------------------------------------------------------------------------------------------ */

describe('cells', () => {
  it('covers a city view with a handful of cells', () => {
    const rects = cellRectsForBounds(DOWNTOWN, MAX_CELLS_PER_VIEW)!;
    expect(rects).toHaveLength(1);
    expect(rects[0]).toHaveLength(2);
    for (const cell of rects[0]) {
      const box = cellBounds(cell);
      expect(box.north - box.south).toBeCloseTo(CELL_DEG, 6);
      expect(box.east - box.west).toBeCloseTo(CELL_DEG, 6);
    }
    const first = cellBounds(rects[0][0]);
    expect(first.south).toBeLessThanOrEqual(DOWNTOWN.south);
    expect(first.west).toBeLessThanOrEqual(DOWNTOWN.west);
  });

  it('gives the same cell for any point inside it, including on its edges', () => {
    const cellAt = (lat: number, lng: number) =>
      cellRectsForBounds({ south: lat, north: lat, west: lng, east: lng }, 1)![0][0];
    expect(cellAt(45.5, -73.6)).toEqual(cellAt(45.55, -73.55));
    expect(cellAt(45.5, -73.6)).not.toEqual(cellAt(45.6, -73.6));
    expect(cellBounds(cellAt(45.5, -73.6))).toEqual({
      south: 45.5,
      north: 45.6,
      west: -73.6,
      east: -73.5,
    });
  });

  it('refuses views that need too many cells', () => {
    const region = { south: 44, north: 47, west: -75, east: -72 };
    expect(cellRectsForBounds(region, MAX_CELLS_PER_VIEW)).toBeNull();
    expect(isViewTooLarge(region)).toBe(true);
    expect(isViewTooLarge(DOWNTOWN)).toBe(false);
  });

  it('does not count a cell that the box only touches with its north or east edge', () => {
    // Views are snapped to a 0.05° grid: half of their edges fall exactly on a cell line.
    const count = (bounds: Parameters<typeof cellRectsForBounds>[0]) =>
      cellRectsForBounds(bounds, 1000)!.flat().length;
    expect(count({ south: 45.4, north: 45.6, west: -73.7, east: -73.5 })).toBe(4);
    expect(count({ south: 45.45, north: 45.55, west: -73.65, east: -73.55 })).toBe(4);
    expect(count({ south: 45.5, north: 45.6, west: -73.6, east: -73.5 })).toBe(1);
    // A box with no height or width is still in one cell.
    expect(count({ south: 45.6, north: 45.6, west: -73.5, east: -73.5 })).toBe(1);
  });

  it('accepts a city seen in a large desktop window, and still refuses a whole region', () => {
    // Montréal at zoom 12 in a 1920 × 1080 window, with the margin the app adds: about
    // 72 km × 40 km, snapped outward to the 0.05° grid.
    expect(isViewTooLarge({ south: 45.3, north: 45.75, west: -74.1, east: -73.1 })).toBe(false);
    // The same window two zoom levels out: four times as wide and as tall.
    expect(isViewTooLarge({ south: 44.6, north: 46.4, west: -75.6, east: -71.6 })).toBe(true);
  });

  it('splits a view that crosses the antimeridian into two rectangles', () => {
    const rects = cellRectsForBounds(
      { south: -17.75, north: -17.65, west: 179.95, east: -179.95 },
      MAX_CELLS_PER_VIEW,
    )!;
    expect(rects).toHaveLength(2);
    expect(cellBounds(rects[0][0]).east).toBe(180);
    expect(cellBounds(rects[1][0]).west).toBe(-180);
  });

  it('stays in range at the poles and the date line', () => {
    expect(
      cellRectsForBounds({ south: 89.99, north: 90, west: 179.99, east: 180 }, 4),
    ).not.toBeNull();
    expect(
      cellRectsForBounds({ south: -90, north: -89.99, west: -180, east: -179.99 }, 4),
    ).not.toBeNull();
  });
});

/* ------------------------------------------------------------------------------------------ */
/* Cached source                                                                               */
/* ------------------------------------------------------------------------------------------ */

function sourceWith(options: { elements?: unknown[]; failing?: () => boolean } = {}) {
  const store = memoryStore();
  let now = NOW;
  const boxes: unknown[] = [];
  const source = () =>
    new OsmPlaceSource({
      store,
      now: () => now,
      fetchBox: async (bounds) => {
        boxes.push(bounds);
        if (options.failing?.()) throw new PlaceError('network');
        return (options.elements ?? MONTREAL_ELEMENTS) as OverpassElement[];
      },
    });
  return { store, boxes, source, advance: (ms: number) => (now += ms) };
}

describe('OsmPlaceSource', () => {
  it('fetches once, then serves the same area from the cache', async () => {
    const { source, boxes } = sourceWith();
    const osm = source();
    const first = await osm.listInBounds(DOWNTOWN);
    expect(first.status).toBe('fresh');
    expect(first.places.map((place) => place.id).sort()).toEqual([
      'osm:node/101',
      'osm:node/103',
      'osm:node/105',
      'osm:relation/304',
    ]);
    expect(boxes).toHaveLength(1);
    // One request for the whole rectangle of cells, aligned on the grid.
    expect(boxes[0]).toEqual({ south: 45.4, north: 45.6, west: -73.6, east: -73.5 });

    const again = await osm.listInBounds({ ...DOWNTOWN, north: 45.51 });
    expect(again.status).toBe('fresh');
    expect(boxes).toHaveLength(1);
  });

  it('returns well-formed read-only places in the requested language', async () => {
    const { source } = sourceWith();
    const osm = source();
    const fr = (await osm.listInBounds(DOWNTOWN, { language: 'fr' })).places.find(
      (place) => place.id === 'osm:node/101',
    )!;
    expect(fr).toMatchObject({
      source: 'osm',
      name: 'Mosquée Al-Omah Al-Islamiah',
      category: 'mosque',
      confirmations: 0,
      mine: false,
      ownerConsent: false,
      osmUrl: 'https://www.openstreetmap.org/node/101',
    });
    const en = (await osm.listInBounds(DOWNTOWN, { language: 'en' })).places.find(
      (place) => place.id === 'osm:node/101',
    )!;
    expect(en.name).toBe('Al-Omah Al-Islamiah Mosque');
  });

  it('only returns places inside the requested box', async () => {
    const { source } = sourceWith();
    const result = await source().listInBounds({
      south: 45.5,
      north: 45.502,
      west: -73.571,
      east: -73.569,
    });
    expect(result.places.map((place) => place.id)).toEqual(['osm:node/101']);
  });

  it('survives an app restart thanks to the device cache', async () => {
    const { source, boxes } = sourceWith();
    await source().listInBounds(DOWNTOWN);
    const afterRestart = source();
    const result = await afterRestart.listInBounds(DOWNTOWN);
    expect(result.places).toHaveLength(4);
    expect(boxes).toHaveLength(1);
    expect(await afterRestart.getById('osm:relation/304')).toMatchObject({
      category: 'multifaith',
    });
  });

  it('finds a cached place by id after a restart, and returns null otherwise', async () => {
    const { source } = sourceWith();
    await source().listInBounds(DOWNTOWN);
    const cold = source();
    expect(await cold.getById('osm:node/103')).toMatchObject({ name: 'Musalla du Centre' });
    expect(await cold.getById('osm:node/999')).toBeNull();
    expect(await cold.getById('c:not-osm')).toBeNull();
  });

  it('serves an older copy at once and refreshes it in the background', async () => {
    const { source, boxes, advance } = sourceWith();
    const osm = source();
    await osm.listInBounds(DOWNTOWN);
    advance(8 * DAY);

    const stale = await osm.listInBounds(DOWNTOWN);
    expect(stale.status).toBe('stale');
    expect(stale.places).toHaveLength(4);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(boxes).toHaveLength(2);
    expect((await osm.listInBounds(DOWNTOWN)).status).toBe('fresh');
  });

  it('keeps working offline with the older copy', async () => {
    let offline = false;
    const { source, advance } = sourceWith({ failing: () => offline });
    const osm = source();
    await osm.listInBounds(DOWNTOWN);
    offline = true;
    advance(30 * DAY);
    const result = await osm.listInBounds(DOWNTOWN);
    expect(result.status).toBe('stale');
    expect(result.places).toHaveLength(4);
  });

  it('reports an error with no data, and drops copies that are too old', async () => {
    let offline = true;
    const { source, advance } = sourceWith({ failing: () => offline });
    const osm = source();
    const empty = await osm.listInBounds(DOWNTOWN);
    expect(empty).toMatchObject({ status: 'error', places: [] });
    expect(empty.error).toBeInstanceOf(PlaceError);

    offline = false;
    await osm.listInBounds(DOWNTOWN);
    offline = true;
    advance(61 * DAY);
    expect(await osm.listInBounds(DOWNTOWN)).toMatchObject({ status: 'error', places: [] });
  });

  it('reports a partial view when only some cells are available', async () => {
    let offline = false;
    const { source } = sourceWith({ failing: () => offline });
    const osm = source();
    await osm.listInBounds(DOWNTOWN);
    offline = true;
    const wider = await osm.listInBounds({ ...DOWNTOWN, east: -73.45 });
    expect(wider.status).toBe('partial');
    expect(wider.places).toHaveLength(4);
  });

  it('asks to zoom in instead of loading a whole region', async () => {
    const { source, boxes } = sourceWith();
    const osm = source();
    await osm.listInBounds(DOWNTOWN);
    const result = await osm.listInBounds({ south: 44, north: 47, west: -75, east: -72 });
    expect(result.status).toBe('too_large');
    // What is already in memory is still shown.
    expect(result.places).toHaveLength(4);
    expect(boxes).toHaveLength(1);
  });

  it('shares one request between simultaneous callers', async () => {
    const { source, boxes } = sourceWith();
    const osm = source();
    const [a, b] = await Promise.all([osm.listInBounds(DOWNTOWN), osm.listInBounds(DOWNTOWN)]);
    expect(a.places).toHaveLength(4);
    expect(b.places).toHaveLength(4);
    expect(boxes).toHaveLength(1);
  });

  it('does not send queued requests for views the user already left', async () => {
    const { source, boxes } = sourceWith({ elements: [] });
    const osm = source();
    const view = (west: number) => ({ south: 45.5, north: 45.55, west, east: west + 0.05 });
    const results = await Promise.all([
      osm.listInBounds(view(-73.6)),
      osm.listInBounds(view(-72.6)),
      osm.listInBounds(view(-71.6)),
    ]);
    // Only the view the user ended on is worth a request; the others were never sent.
    expect(boxes).toEqual([{ south: 45.5, north: 45.6, west: -71.6, east: -71.5 }]);
    expect(results.map((result) => result.status)).toEqual(['error', 'error', 'fresh']);
  });

  it('fetches both sides of the antimeridian', async () => {
    const { source, boxes } = sourceWith({ elements: [] });
    const result = await source().listInBounds({
      south: -17.75,
      north: -17.65,
      west: 179.95,
      east: -179.95,
    });
    expect(result.status).toBe('fresh');
    expect(boxes).toHaveLength(2);
  });

  it('forgets the least recently used cells beyond the cap', async () => {
    const { source, store } = sourceWith({ elements: [] });
    const osm = source();
    for (let i = 0; i < MAX_STORED_CELLS + 10; i++) {
      const west = -100 + i * 0.2;
      await osm.listInBounds({ south: 10.01, north: 10.02, west, east: west + 0.01 });
    }
    const cells = [...store.data.keys()].filter((name) => name.startsWith('osm.cell.'));
    expect(cells).toHaveLength(MAX_STORED_CELLS);
    // The cells of the view on screen can never be among the forgotten ones.
    expect(MAX_STORED_CELLS).toBeGreaterThanOrEqual(2 * MAX_CELLS_PER_VIEW);
  });

  it('ignores damaged cache entries', async () => {
    const { source, store, boxes } = sourceWith();
    await source().listInBounds(DOWNTOWN);
    for (const name of [...store.data.keys()].filter((key) => key.startsWith('osm.cell.'))) {
      store.data.set(name, {
        at: NOW,
        records: [
          { ref: 'node/1', lat: 'bad' },
          null,
          { ref: '<script>', lat: 1, lng: 1, name: 'x', category: 'mosque' },
        ],
      });
    }
    const result = await source().listInBounds(DOWNTOWN);
    expect(result.places).toEqual([]);
    expect(boxes).toHaveLength(1);
  });

  it('clears its cache', async () => {
    const { source, store, boxes } = sourceWith();
    const osm = source();
    await osm.listInBounds(DOWNTOWN);
    await osm.clearCache();
    expect([...store.data.keys()]).toEqual([]);
    await osm.listInBounds(DOWNTOWN);
    expect(boxes).toHaveLength(2);
  });
});

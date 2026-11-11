import type { Bounds } from '@/lib/geo';

import type { OsmResult } from './osm/source';
import {
  IDLE_REGION,
  REGION_GRID_DEG,
  RegionLoader,
  requestBoundsFor,
  type RegionState,
} from './region-loader';
import { PlaceError, type Place } from './types';

const place = (id: string, lat: number, lng: number): Place => ({
  id,
  source: id.startsWith('osm:') ? 'osm' : 'community',
  name: id,
  category: 'mosque',
  lat,
  lng,
  address: null,
  notes: null,
  hours: null,
  amenities: [],
  ownerConsent: false,
  confirmations: 0,
  lastConfirmedAt: null,
  createdAt: null,
  updatedAt: null,
  mine: false,
  confirmedByMe: false,
  reportedByMe: false,
  hidden: false,
  website: null,
  osmUrl: null,
});

/** A phone-sized view around a point, about 1.5 km wide. */
const viewAround = (lat: number, lng: number, half = 0.008): Bounds => ({
  south: lat - half,
  north: lat + half,
  west: lng - half,
  east: lng + half,
});
const DOWNTOWN = viewAround(45.5019, -73.5674);
const SUBURB = viewAround(45.5019, -73.3);

type Call<T> = {
  bounds: Bounds;
  language?: string;
  signal: AbortSignal;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
};

/** A loader whose two sources answer only when the test says so. */
function setup() {
  let now = Date.parse('2026-11-11T12:00:00Z');
  const osmCalls: Call<OsmResult>[] = [];
  const contributedCalls: Call<Place[]>[] = [];
  const shown = { osm: [] as Place[], contributed: [] as Place[], region: IDLE_REGION };

  const loader = new RegionLoader(
    {
      listOsm: (bounds, { signal, language }) =>
        new Promise((resolve, reject) => {
          osmCalls.push({ bounds, language, signal, resolve, reject });
        }),
      listContributed: (bounds, { signal }) =>
        new Promise((resolve, reject) => {
          contributedCalls.push({ bounds, signal, resolve, reject });
        }),
    },
    () => now,
  );
  loader.listen({
    osm: (places) => {
      shown.osm = places;
    },
    contributed: (places) => {
      shown.contributed = places;
    },
    region: (update) => {
      shown.region = update(shown.region);
    },
  });

  /** Lets the promise chains inside the loader run. */
  const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  /** Answers the latest request of each source. */
  const answer = async (osm: OsmResult, contributed: Place[] = []) => {
    osmCalls[osmCalls.length - 1].resolve(osm);
    contributedCalls[contributedCalls.length - 1].resolve(contributed);
    await settle();
  };
  const ids = () => [...shown.contributed, ...shown.osm].map((p) => p.id);
  return {
    loader,
    osmCalls,
    contributedCalls,
    shown,
    settle,
    answer,
    ids,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const fresh = (...places: Place[]): OsmResult => ({ places, status: 'fresh' });
const A = place('osm:node/1', 45.5019, -73.5674);
const B = place('osm:node/2', 45.5019, -73.3);
const C = place('c:11111111-1111-4111-8111-111111111111', 45.503, -73.57);

describe('requestBoundsFor', () => {
  it('asks for a wider box on a coarse grid, never the view itself', () => {
    const box = requestBoundsFor(DOWNTOWN);
    for (const value of Object.values(box)) {
      expect(Math.abs(value / REGION_GRID_DEG - Math.round(value / REGION_GRID_DEG))).toBeLessThan(
        1e-6,
      );
    }
    expect(box.south).toBeLessThan(DOWNTOWN.south);
    expect(box.north).toBeGreaterThan(DOWNTOWN.north);
    expect(box.west).toBeLessThan(DOWNTOWN.west);
    expect(box.east).toBeGreaterThan(DOWNTOWN.east);
  });
});

describe('RegionLoader', () => {
  it('asks both sources for the same coarse box and reports progress', async () => {
    const t = setup();
    t.loader.load(DOWNTOWN, 'fr');
    expect(t.shown.region).toEqual<RegionState>({ ...IDLE_REGION, loading: true });
    expect(t.osmCalls).toHaveLength(1);
    expect(t.contributedCalls).toHaveLength(1);
    expect(t.osmCalls[0].bounds).toEqual(requestBoundsFor(DOWNTOWN));
    expect(t.contributedCalls[0].bounds).toEqual(requestBoundsFor(DOWNTOWN));
    expect(t.osmCalls[0].language).toBe('fr');

    await t.answer(fresh(A), [C]);
    expect(t.ids()).toEqual([C.id, A.id]);
    expect(t.shown.region).toEqual<RegionState>({ ...IDLE_REGION, osmStatus: 'fresh' });
  });

  it('needs no request for a nearby view, for five minutes', async () => {
    const t = setup();
    t.loader.load(DOWNTOWN, 'fr');
    await t.answer(fresh(A));

    t.loader.load(viewAround(45.503, -73.565), 'fr');
    expect(t.osmCalls).toHaveLength(1);

    t.advance(6 * 60_000);
    t.loader.load(viewAround(45.503, -73.565), 'fr');
    expect(t.osmCalls).toHaveLength(2);
  });

  it('asks again in another language, and when told to reload', async () => {
    const t = setup();
    t.loader.load(DOWNTOWN, 'fr');
    await t.answer(fresh(A));

    t.loader.load(DOWNTOWN, 'en');
    expect(t.osmCalls).toHaveLength(2);
    expect(t.osmCalls[1].language).toBe('en');
    await t.answer(fresh(A));

    t.loader.reload('en');
    expect(t.osmCalls).toHaveLength(3);
  });

  it('asks the user to zoom in on a view that is too wide, without asking the servers', async () => {
    const t = setup();
    // A phone zoomed out to see the whole metropolitan area (about 60 km across).
    const wide = viewAround(45.5019, -73.5674, 0.4);
    t.loader.load(wide, 'fr');
    expect(t.shown.region).toEqual<RegionState>({ ...IDLE_REGION, tooLarge: true });
    expect(t.osmCalls).toHaveLength(0);
    expect(t.contributedCalls).toHaveLength(0);
  });

  it('loads normally after zooming back in from a view that was too wide', async () => {
    const t = setup();
    t.loader.load(viewAround(45.5019, -73.5674, 0.4), 'fr');
    // Zooming into a neighbourhood inside that wide view: it must be fetched, not assumed.
    t.loader.load(DOWNTOWN, 'fr');
    expect(t.osmCalls).toHaveLength(1);
    expect(t.shown.region.tooLarge).toBe(false);
    await t.answer(fresh(A));
    expect(t.ids()).toEqual([A.id]);
  });

  it('keeps what was loaded while the user zooms out too far and comes back', async () => {
    const t = setup();
    t.loader.load(DOWNTOWN, 'fr');
    await t.answer(fresh(A));
    t.loader.load(viewAround(45.5019, -73.5674, 0.4), 'fr');
    expect(t.shown.region.tooLarge).toBe(true);
    t.loader.load(DOWNTOWN, 'fr');
    expect(t.shown.region.tooLarge).toBe(false);
    expect(t.osmCalls).toHaveLength(1);
    expect(t.ids()).toEqual([A.id]);
  });

  it('shows the hint when the OpenStreetMap layer itself says the view is too wide', async () => {
    const t = setup();
    t.loader.load(DOWNTOWN, 'fr');
    await t.answer({ places: [], status: 'too_large' });
    expect(t.shown.region.tooLarge).toBe(true);
    expect(t.shown.region.loading).toBe(false);
  });

  it.each(['partial', 'error', 'too_large'] as const)(
    'does not reuse an answer whose OpenStreetMap part is "%s"',
    async (status) => {
      const t = setup();
      t.loader.load(DOWNTOWN, 'fr');
      await t.answer({ places: [], status });
      expect(t.shown.region.osmStatus).toBe(status);
      // Moving the map a little — or simply being asked again — really tries again.
      t.loader.load(DOWNTOWN, 'fr');
      expect(t.osmCalls).toHaveLength(2);
    },
  );

  it('does not reuse an answer when the shared places could not be loaded', async () => {
    const t = setup();
    t.loader.load(DOWNTOWN, 'fr');
    t.osmCalls[0].resolve(fresh(A));
    t.contributedCalls[0].reject(new PlaceError('network'));
    await t.settle();
    expect(t.shown.region).toEqual<RegionState>({
      ...IDLE_REGION,
      osmStatus: 'fresh',
      contributedError: 'network',
    });
    expect(t.ids()).toEqual([A.id]);

    t.loader.load(DOWNTOWN, 'fr');
    expect(t.contributedCalls).toHaveLength(2);
    await t.answer(fresh(A), [C]);
    expect(t.shown.region.contributedError).toBeNull();
    expect(t.ids()).toEqual([C.id, A.id]);
  });

  it('reports an OpenStreetMap failure without losing the shared places', async () => {
    const t = setup();
    t.loader.load(DOWNTOWN, 'fr');
    t.osmCalls[0].reject(new Error('boom'));
    t.contributedCalls[0].resolve([C]);
    await t.settle();
    expect(t.shown.region).toEqual<RegionState>({ ...IDLE_REGION, osmStatus: 'error' });
    expect(t.ids()).toEqual([C.id]);
  });

  it('ignores the answer for an area the user has already left', async () => {
    const t = setup();
    t.loader.load(DOWNTOWN, 'fr');
    t.loader.load(SUBURB, 'fr');
    expect(t.osmCalls[0].signal.aborted).toBe(true);

    t.osmCalls[0].resolve(fresh(A));
    t.contributedCalls[0].resolve([C]);
    await t.settle();
    expect(t.ids()).toEqual([]);
    expect(t.shown.region.loading).toBe(true);

    await t.answer(fresh(B));
    expect(t.ids()).toEqual([B.id]);
    expect(t.shown.region.loading).toBe(false);
  });

  it('coming back to a loaded area while another is still loading shows that area again', async () => {
    const t = setup();
    t.loader.load(DOWNTOWN, 'fr');
    await t.answer(fresh(A), [C]);

    // Pan away; the answer is slow. Pan back before it arrives.
    t.loader.load(SUBURB, 'fr');
    t.loader.load(DOWNTOWN, 'fr');
    expect(t.osmCalls[1].signal.aborted).toBe(true);

    // The late answer for the other area must not replace what is on screen.
    t.osmCalls[1].resolve(fresh(B));
    t.contributedCalls[1].resolve([]);
    await t.settle();
    expect(t.ids()).toEqual([C.id, A.id]);

    // The area being looked at is asked again (cheap: it is cached) and is what ends up shown.
    expect(t.osmCalls).toHaveLength(3);
    expect(t.osmCalls[2].bounds).toEqual(requestBoundsFor(DOWNTOWN));
    await t.answer(fresh(A), [C]);
    expect(t.ids()).toEqual([C.id, A.id]);
    expect(t.shown.region).toEqual<RegionState>({ ...IDLE_REGION, osmStatus: 'fresh' });
  });

  it('does the same when only half of the other area had arrived', async () => {
    const t = setup();
    t.loader.load(DOWNTOWN, 'fr');
    await t.answer(fresh(A), [C]);

    t.loader.load(SUBURB, 'fr');
    t.osmCalls[1].resolve(fresh(B)); // the mosques of the other area arrive…
    await t.settle();
    expect(t.shown.osm.map((p) => p.id)).toEqual([B.id]);

    t.loader.load(DOWNTOWN, 'fr'); // …and the user pans back before the rest does
    expect(t.osmCalls).toHaveLength(3);
    await t.answer(fresh(A), [C]);
    expect(t.ids()).toEqual([C.id, A.id]);
  });

  it('forgets everything on reset, and stops listening on cancel', async () => {
    const t = setup();
    t.loader.load(DOWNTOWN, 'fr');
    await t.answer(fresh(A));
    t.loader.reset();
    t.loader.load(DOWNTOWN, 'fr');
    expect(t.osmCalls).toHaveLength(2);

    t.loader.cancel();
    await t.answer(fresh(B));
    expect(t.ids()).toEqual([A.id]);
  });

  it('refuses a view that spans a whole region even near the poles', () => {
    const t = setup();
    t.loader.load({ south: 60, north: 62, west: 5, east: 12 }, 'fr');
    expect(t.shown.region.tooLarge).toBe(true);
    expect(t.osmCalls).toHaveLength(0);
  });
});

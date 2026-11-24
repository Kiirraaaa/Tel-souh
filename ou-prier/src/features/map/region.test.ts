import { boundsContain } from '@/lib/geo';

import {
  FIT_MAX_ZOOM,
  deltasForZoom,
  longitudeDeltaForZoom,
  mapRegionForZoom,
  mapRegionFromNative,
  planFitBounds,
  regionForZoom,
  zoomForLongitudeDelta,
} from './region';

const PHONE = { width: 390, height: 844 };
const PREVIEW = { width: 358, height: 180 };
const TABLET = { width: 1024, height: 768 };

describe('zoom ⇄ spans', () => {
  it('matches the Web Mercator scale: zoom 0 shows 360° in 256 points', () => {
    expect(longitudeDeltaForZoom(0, 256)).toBeCloseTo(360, 10);
    expect(longitudeDeltaForZoom(1, 256)).toBeCloseTo(180, 10);
    expect(zoomForLongitudeDelta(360, 256)).toBeCloseTo(0, 10);
  });

  it('round-trips zoom → spans → zoom at several latitudes and sizes', () => {
    for (const size of [PHONE, PREVIEW, TABLET]) {
      for (const lat of [0, 21.4225, 45.5017, -33.87, 64.1466, 78.2232]) {
        for (const zoom of [3, 7.5, 12, 15, 16.25, 19]) {
          const deltas = deltasForZoom(zoom, lat, size);
          expect(deltas).not.toBeNull();
          expect(zoomForLongitudeDelta(deltas!.longitudeDelta, size.width)).toBeCloseTo(zoom, 9);
          const region = mapRegionForZoom({ lat, lng: 10 }, zoom, size);
          expect(region!.zoom).toBeCloseTo(zoom, 9);
        }
      }
    }
  });

  it('gives a latitude span that follows the aspect ratio and shrinks towards the poles', () => {
    const equator = deltasForZoom(14, 0, PHONE)!;
    // At the equator Mercator is locally isotropic: spans follow the view's proportions.
    expect(equator.latitudeDelta / equator.longitudeDelta).toBeCloseTo(844 / 390, 3);
    const montreal = deltasForZoom(14, 45.5, PHONE)!;
    expect(montreal.longitudeDelta).toBeCloseTo(equator.longitudeDelta, 12);
    // About cos(45.5°) of the equator's span at city scale.
    expect(montreal.latitudeDelta / equator.latitudeDelta).toBeCloseTo(
      Math.cos((45.5 * Math.PI) / 180),
      2,
    );
    const svalbard = deltasForZoom(14, 78.2, PHONE)!;
    expect(svalbard.latitudeDelta).toBeLessThan(montreal.latitudeDelta);
  });

  it('refuses sizes, zooms and spans that cannot describe a view', () => {
    expect(longitudeDeltaForZoom(Number.NaN, 390)).toBeNull();
    expect(longitudeDeltaForZoom(12, 0)).toBeNull();
    expect(zoomForLongitudeDelta(0, 390)).toBeNull();
    expect(zoomForLongitudeDelta(-1, 390)).toBeNull();
    expect(zoomForLongitudeDelta(Number.NaN, 390)).toBeNull();
    expect(zoomForLongitudeDelta(0.01, 0)).toBeNull();
    expect(deltasForZoom(12, 45, { width: 0, height: 844 })).toBeNull();
    expect(deltasForZoom(12, 45, { width: 390, height: 0 })).toBeNull();
    expect(deltasForZoom(12, Number.NaN, PHONE)).toBeNull();
    expect(deltasForZoom(Number.POSITIVE_INFINITY, 45, PHONE)).toBeNull();
    expect(regionForZoom({ lat: Number.NaN, lng: 2 }, 12, PHONE)).toBeNull();
  });

  it('keeps initial regions inside what MapKit accepts', () => {
    const tiny = regionForZoom({ lat: 89.9, lng: 190 }, 0, PHONE)!;
    expect(tiny.latitude).toBeLessThanOrEqual(85.06);
    expect(tiny.longitude).toBeCloseTo(-170, 10);
    expect(tiny.latitudeDelta).toBeLessThanOrEqual(180);
    expect(tiny.longitudeDelta).toBeLessThanOrEqual(360);
  });
});

describe('mapRegionFromNative', () => {
  const native = {
    latitude: 45.5017,
    longitude: -73.5673,
    latitudeDelta: 0.04,
    longitudeDelta: 0.02,
  };

  it('reports the centre, a zoom from the longitude span, and bounds that contain the centre', () => {
    const region = mapRegionFromNative(native, PHONE)!;
    expect(region.center).toEqual({ lat: 45.5017, lng: -73.5673 });
    expect(region.zoom).toBeCloseTo(Math.log2((360 * (390 / 256)) / 0.02), 10);
    expect(region.bounds.south).toBeCloseTo(45.4817, 10);
    expect(region.bounds.north).toBeCloseTo(45.5217, 10);
    expect(region.bounds.west).toBeCloseTo(-73.5773, 10);
    expect(region.bounds.east).toBeCloseTo(-73.5573, 10);
    expect(boundsContain(region.bounds, region.center)).toBe(true);
  });

  it('keeps the centre inside the bounds across the antimeridian and for the whole world', () => {
    const fiji = mapRegionFromNative(
      { ...native, latitude: -17.7, longitude: 179.99, longitudeDelta: 1 },
      PHONE,
    )!;
    expect(fiji.bounds.west).toBeGreaterThan(fiji.bounds.east);
    expect(boundsContain(fiji.bounds, fiji.center)).toBe(true);
    const world = mapRegionFromNative(
      { latitude: 0, longitude: 0, latitudeDelta: 170, longitudeDelta: 360 },
      PHONE,
    )!;
    expect(world.bounds).toEqual({ south: -85, north: 85, west: -180, east: 180 });
    const pole = mapRegionFromNative(
      { latitude: 80, longitude: 0, latitudeDelta: 30, longitudeDelta: 40 },
      PHONE,
    )!;
    expect(pole.bounds.north).toBe(90);
  });

  it('returns null for nonsense, so the event is ignored', () => {
    expect(mapRegionFromNative(null, PHONE)).toBeNull();
    expect(mapRegionFromNative(native, null)).toBeNull();
    expect(mapRegionFromNative(native, { width: 0, height: 0 })).toBeNull();
    expect(mapRegionFromNative({ ...native, latitudeDelta: 0 }, PHONE)).toBeNull();
    expect(mapRegionFromNative({ ...native, longitudeDelta: -0.1 }, PHONE)).toBeNull();
    expect(mapRegionFromNative({ ...native, latitude: Number.NaN }, PHONE)).toBeNull();
    expect(mapRegionFromNative({ ...native, latitude: 120 }, PHONE)).toBeNull();
    expect(mapRegionFromNative({ latitude: 1, longitude: 2 }, PHONE)).toBeNull();
  });
});

describe('planFitBounds', () => {
  const montreal = { south: 45.4, north: 45.6, west: -73.8, east: -73.4 };

  it("uses MapKit's fit with the two corners and the padding for ordinary boxes", () => {
    const plan = planFitBounds(montreal, 48, PHONE)!;
    expect(plan.kind).toBe('coordinates');
    if (plan.kind !== 'coordinates') return;
    expect(plan.coordinates).toEqual([
      { latitude: 45.4, longitude: -73.8 },
      { latitude: 45.6, longitude: -73.4 },
    ]);
    expect(plan.edgePadding).toEqual({ top: 48, right: 48, bottom: 48, left: 48 });
  });

  it('keeps a usable padding: default 40, never more than a quarter of the view', () => {
    const plan = planFitBounds(montreal, undefined, PHONE);
    expect(plan?.kind === 'coordinates' && plan.edgePadding.top).toBe(40);
    const small = planFitBounds(montreal, 500, PREVIEW);
    expect(small?.kind === 'coordinates' && small.edgePadding.top).toBe(45);
  });

  it('does not zoom past the limit for a single place or a tiny box', () => {
    const point = { south: 45.5, north: 45.5, west: -73.56, east: -73.56 };
    const plan = planFitBounds(point, 40, PHONE)!;
    expect(plan.kind).toBe('region');
    if (plan.kind !== 'region') return;
    expect(plan.region.latitude).toBeCloseTo(45.5, 10);
    expect(plan.region.longitude).toBeCloseTo(-73.56, 10);
    expect(zoomForLongitudeDelta(plan.region.longitudeDelta, PHONE.width)).toBeCloseTo(
      FIT_MAX_ZOOM,
      9,
    );
  });

  it('computes a region centred across the antimeridian instead of joining the corners the long way', () => {
    const plan = planFitBounds({ south: -19, north: -16, west: 177, east: -179 }, 20, PHONE)!;
    expect(plan.kind).toBe('region');
    if (plan.kind !== 'region') return;
    expect(Math.abs(plan.region.longitude)).toBeCloseTo(179, 6);
    expect(plan.region.longitudeDelta).toBeGreaterThanOrEqual(4);
    expect(plan.region.longitudeDelta).toBeLessThan(40);
  });

  it('refuses boxes and sizes that make no sense', () => {
    expect(planFitBounds(montreal, 40, { width: 0, height: 844 })).toBeNull();
    expect(planFitBounds(montreal, 40, null)).toBeNull();
    expect(planFitBounds({ ...montreal, south: 46 }, 40, PHONE)).toBeNull();
    expect(planFitBounds({ ...montreal, north: Number.NaN }, 40, PHONE)).toBeNull();
    expect(planFitBounds({ ...montreal, west: -200 }, 40, PHONE)).toBeNull();
  });
});

import { boundsContain } from '@/lib/geo';

import {
  FIT_MAX_ZOOM,
  deltasForZoom,
  longitudeDeltaForZoom,
  mapRegionForZoom,
  mapRegionFromApple,
  mapRegionFromNative,
  NO_BARS,
  centreYFromK,
  kFromCentreY,
  mapKitPadding,
  modelFrame,
  nativeRegionToShow,
  planFitBounds,
  regionForZoom,
  sanitizeBars,
  targetY,
  usableInset,
  zoomForLongitudeDelta,
  type NativeRegion,
  type Size,
  type SystemBars,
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

/* ---------------------------------------------------------------------------------------- */
/* Apple's map: MapKit's margins, the system's bars, a covered bottom                         */
/* ---------------------------------------------------------------------------------------- */

const merc = (lat: number) =>
  (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * 180) / Math.PI;
const perDegree = (zoom: number) => (256 * 2 ** zoom) / 360;

/** The iPhone of the first screenshot (430 × 932 pt) and its bars on the map tab. */
const IPHONE = { width: 430, height: 932 };
const TAB_BARS: SystemBars = { top: 59, bottom: 83 };
/** The position picker: under a transparent header, above a bar of its own. */
const PICKER = { width: 430, height: 820 };

/**
 * A stand-in for MapKit with layout margins `top` and `bottom` (what UIKit makes of
 * `mapPadding` plus the safe area): like `regionThatFits:`, it keeps the centre of the region
 * asked for and grows the span that is too small for the part inside the margins (Mercator),
 * draws that centre in the middle of that part, and reports the centre with the spans of that
 * part. Also says where any latitude is drawn.
 */
function mapKit(requested: NativeRegion, size: Size, top: number, bottom: number) {
  const areaHeight = size.height - top - bottom;
  const zoomX = Math.log2((360 * (size.width / 256)) / requested.longitudeDelta);
  const ySpan =
    merc(requested.latitude + requested.latitudeDelta / 2) -
    merc(requested.latitude - requested.latitudeDelta / 2);
  const zoomY = Math.log2((360 * (areaHeight / 256)) / ySpan);
  const zoom = Math.min(zoomX, zoomY);
  const centreY = top + areaHeight / 2;
  const reported: NativeRegion = {
    latitude: requested.latitude,
    longitude: requested.longitude,
    longitudeDelta: (360 * (size.width / 256)) / 2 ** zoom,
    latitudeDelta: deltasForZoom(zoom, requested.latitude, { ...size, height: areaHeight })!
      .latitudeDelta,
  };
  const yOf = (lat: number) => centreY + (merc(requested.latitude) - merc(lat)) * perDegree(zoom);
  return { reported, zoom, yOf, centreY };
}

/** MapKit as the margins are expected to behave: bars added to the padding given. */
const realMapKit = (requested: NativeRegion, size: Size, covered: number, bars: SystemBars) =>
  mapKit(requested, size, bars.top, mapKitPadding(covered, bars, size.height) + bars.bottom);

describe('Apple: the bars and the padding', () => {
  it('gives MapKit only what the sheet covers beyond the bottom bar (the screenshot: 419 − 83)', () => {
    expect(mapKitPadding(419, TAB_BARS, 932)).toBe(336);
    // A collapsed sheet lower than the bar: nothing.
    expect(mapKitPadding(60, TAB_BARS, 932)).toBe(0);
    expect(mapKitPadding(0, NO_BARS, 932)).toBe(0);
    expect(mapKitPadding(Number.NaN, TAB_BARS, 932)).toBe(0);
  });

  it('always leaves MapKit 80 points to draw into, however much the sheet covers', () => {
    // A sheet at full height: `usableInset` says 852 of 932 are covered. Told as it is, MapKit
    // would keep 932 − 59 − 852 = 21 points between its margins.
    const covered = usableInset(900, IPHONE.height);
    expect(covered).toBe(852);
    const padding = mapKitPadding(covered, TAB_BARS, IPHONE.height);
    expect(padding).toBe(932 - 59 - 80 - 83);
    const frame = modelFrame(IPHONE, covered, TAB_BARS);
    expect(frame.fitHeight).toBe(80);
    // The model describes the margins MapKit really gets: top bar … padding + bottom bar.
    expect(frame.centreY).toBe((59 + (932 - padding - 83)) / 2);
    // A header taller than what must stay uncovered (the picker never has a sheet, but still).
    expect(mapKitPadding(700, { top: 150, bottom: 0 }, 820)).toBe(820 - 150 - 80);
    expect(modelFrame(PICKER, 700, { top: 150, bottom: 0 }).fitHeight).toBe(80);
    // Below the limit nothing changes.
    expect(mapKitPadding(419, TAB_BARS, IPHONE.height)).toBe(336);
  });

  it('models where MapKit draws its centre, and the height it fits into', () => {
    // The tab, sheet at half height: between 59 and 932 − 419.
    expect(modelFrame(IPHONE, 419, TAB_BARS)).toEqual({ centreY: (59 + 513) / 2, fitHeight: 454 });
    // Sheet collapsed under the bar: the bar decides.
    expect(modelFrame(IPHONE, 60, TAB_BARS).centreY).toBe((59 + 932 - 83) / 2);
    // The picker: 100 points of header, nothing covered: 50 points below the middle.
    expect(modelFrame(PICKER, 0, { top: 100, bottom: 0 }).centreY).toBe(PICKER.height / 2 + 50);
    // A preview: the middle.
    expect(modelFrame(PREVIEW, 0, NO_BARS).centreY).toBe(90);
  });

  it('turns a measured centre into a constant that predicts any other padding', () => {
    const model = (covered: number) => modelFrame(IPHONE, covered, TAB_BARS).centreY;
    const k = kFromCentreY(model(419), IPHONE, mapKitPadding(419, TAB_BARS, IPHONE.height));
    expect(k).toBeCloseTo(59 - 83, 9);
    for (const covered of [120, 300, 600]) {
      expect(centreYFromK(k, IPHONE, mapKitPadding(covered, TAB_BARS, IPHONE.height))).toBeCloseTo(
        model(covered),
        9,
      );
    }
  });

  it('cleans bars that cannot describe the view', () => {
    expect(sanitizeBars({ top: 59, bottom: 83 }, 932)).toEqual({ top: 59, bottom: 83 });
    expect(sanitizeBars(undefined, 932)).toEqual(NO_BARS);
    expect(sanitizeBars({ top: Number.NaN, bottom: -3 }, 932)).toEqual(NO_BARS);
    expect(sanitizeBars({ top: 5000, bottom: 10 }, 400)).toEqual({ top: 200, bottom: 10 });
  });

  it('keeps the usable inset rule of the Leaflet page', () => {
    expect(usableInset(358, 844)).toBe(358);
    expect(usableInset(900, 844)).toBe(764);
    expect(usableInset(0, 844)).toBe(0);
    expect(usableInset(-10, 844)).toBe(0);
    expect(usableInset(undefined, 844)).toBe(0);
    expect(usableInset(Number.NaN, 844)).toBe(0);
  });
});

describe('Apple: the map tab, flyTo and the regions reported', () => {
  const latitudes = [0, 21.4225, 45.5017, -33.87, 64.1466, 78.2232];
  const covers = [0, 60, 120, 419, 600];
  const zooms = [5, 12, 15.5, 18];

  it('draws the target in the middle of the uncovered part, at exactly the zoom asked for', () => {
    for (const lat of latitudes) {
      for (const covered of covers) {
        for (const zoom of zooms) {
          const frame = modelFrame(IPHONE, covered, TAB_BARS);
          const asked = nativeRegionToShow({ lat, lng: 10.25 }, zoom, IPHONE, covered, frame)!;
          const shown = realMapKit(asked, IPHONE, covered, TAB_BARS);
          expect(shown.zoom).toBeCloseTo(zoom, 9);
          expect(shown.yOf(lat)).toBeCloseTo((IPHONE.height - covered) / 2, 6);
          expect(asked.longitude).toBe(10.25);
        }
      }
    }
  });

  it('reports the WHOLE map: centre at mid-height, bounds at the edges, same zoom, the inset', () => {
    for (const lat of latitudes) {
      for (const covered of covers) {
        for (const zoom of zooms) {
          const frame = modelFrame(IPHONE, covered, TAB_BARS);
          const asked = nativeRegionToShow({ lat, lng: -3 }, zoom, IPHONE, covered, frame)!;
          const shown = realMapKit(asked, IPHONE, covered, TAB_BARS);
          const region = mapRegionFromApple(shown.reported, IPHONE, covered, frame.centreY)!;
          expect(region.zoom).toBeCloseTo(zoom, 9);
          expect(region.coveredBottom).toBe(covered > 0 ? covered : undefined);
          expect(shown.yOf(region.center.lat)).toBeCloseTo(IPHONE.height / 2, 6);
          expect(shown.yOf(region.bounds.north)).toBeCloseTo(0, 6);
          expect(shown.yOf(region.bounds.south)).toBeCloseTo(IPHONE.height, 6);
          expect(region.center.lng).toBe(-3);
          expect(boundsContain(region.bounds, region.center)).toBe(true);
        }
      }
    }
  });

  it('does not drift: recentring again and again without a zoom keeps the zoom', () => {
    let zoom = 15;
    for (let i = 0; i < 25; i++) {
      const target = { lat: 45.5 + i * 0.001, lng: -73.57 };
      const frame = modelFrame(IPHONE, 419, TAB_BARS);
      const shown = realMapKit(
        nativeRegionToShow(target, zoom, IPHONE, 419, frame)!,
        IPHONE,
        419,
        TAB_BARS,
      );
      zoom = mapRegionFromApple(shown.reported, IPHONE, 419, frame.centreY)!.zoom;
    }
    expect(zoom).toBeCloseTo(15, 9);
  });

  it('keeps the zoom even when the model is wrong about the bars (the measurement fixes the place)', () => {
    // MapKit's real bars are 20 points taller at the bottom and 10 at the top than said.
    const real = { top: 69, bottom: 103 };
    const frame = modelFrame(IPHONE, 419, TAB_BARS);
    const asked = nativeRegionToShow({ lat: 45.5, lng: -73.57 }, 15, IPHONE, 419, frame)!;
    const shown = mapKit(
      asked,
      IPHONE,
      real.top,
      mapKitPadding(419, TAB_BARS, IPHONE.height) + real.bottom,
    );
    expect(shown.zoom).toBeCloseTo(15, 9);
    // Drawn where MapKit's centre really is, i.e. off by the model's error, which a measured
    // centre then removes:
    const measured = shown.centreY;
    const fixed = nativeRegionToShow({ lat: 45.5, lng: -73.57 }, 15, IPHONE, 419, {
      ...frame,
      centreY: measured,
    })!;
    const again = mapKit(
      fixed,
      IPHONE,
      real.top,
      mapKitPadding(419, TAB_BARS, IPHONE.height) + real.bottom,
    );
    expect(again.yOf(45.5)).toBeCloseTo((IPHONE.height - 419) / 2, 6);
    expect(again.zoom).toBeCloseTo(15, 9);
  });

  it('(why) the old padding counted the bar twice: the logo and the centre went 83/2 points up', () => {
    const doubled = mapKit(
      regionForZoom({ lat: 45.5, lng: -73.57 }, 15, IPHONE)!,
      IPHONE,
      59,
      419 + 83,
    );
    const right = modelFrame(IPHONE, 419, TAB_BARS).centreY;
    expect(right - doubled.centreY).toBeCloseTo(83 / 2, 9);
  });

  it('refuses what cannot describe a view', () => {
    const frame = modelFrame(IPHONE, 300, TAB_BARS);
    expect(nativeRegionToShow({ lat: Number.NaN, lng: 0 }, 12, IPHONE, 300, frame)).toBeNull();
    expect(nativeRegionToShow({ lat: 45, lng: 0 }, Number.NaN, IPHONE, 300, frame)).toBeNull();
    expect(nativeRegionToShow({ lat: 45, lng: 0 }, 12, null, 300, frame)).toBeNull();
    expect(
      nativeRegionToShow({ lat: 45, lng: 0 }, 12, IPHONE, 300, {
        centreY: Number.NaN,
        fitHeight: 1,
      }),
    ).toBeNull();
    expect(mapRegionFromApple(null, IPHONE, 300, frame.centreY)).toBeNull();
    expect(
      mapRegionFromApple(
        { latitude: 1, longitude: 2, latitudeDelta: 0, longitudeDelta: 1 },
        IPHONE,
        300,
        frame.centreY,
      ),
    ).toBeNull();
  });
});

describe('Apple: the position picker, the point under the pin', () => {
  // The pin's tip is drawn at the middle of the view (`AppleMap` styles.pin).
  const tipY = (size: Size) => size.height / 2;
  const metres = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
    const dLat = (a.lat - b.lat) * 111_320;
    const dLng = (a.lng - b.lng) * 111_320 * Math.cos((a.lat * Math.PI) / 180);
    return Math.hypot(dLat, dLng);
  };

  it('brings the target under the tip and reports the target back, whatever the header', () => {
    for (const header of [0, 100, 150]) {
      const bars = { top: header, bottom: 0 };
      for (const target of [
        { lat: 45.5017, lng: -73.5673 },
        { lat: 21.4225, lng: 39.8262 },
        { lat: -33.87, lng: 151.21 },
        { lat: 64.1466, lng: -21.9426 },
      ]) {
        for (const zoom of [14, 17, 19]) {
          const frame = modelFrame(PICKER, 0, bars);
          expect(targetY(PICKER, 0)).toBe(tipY(PICKER));
          const asked = nativeRegionToShow(target, zoom, PICKER, 0, frame)!;
          const shown = realMapKit(asked, PICKER, 0, bars);
          expect(shown.zoom).toBeCloseTo(zoom, 9);
          expect(shown.yOf(target.lat)).toBeCloseTo(tipY(PICKER), 6);
          const region = mapRegionFromApple(shown.reported, PICKER, 0, frame.centreY)!;
          expect(metres(region.center, target)).toBeLessThan(0.01);
          expect(region.coveredBottom).toBeUndefined();
        }
      }
    }
  });

  it('(why) reporting MapKit’s own centre would save a place about 40 m south of the pin', () => {
    const target = { lat: 45.5017, lng: -73.5673 };
    const frame = modelFrame(PICKER, 0, { top: 100, bottom: 0 });
    const shown = realMapKit(nativeRegionToShow(target, 17, PICKER, 0, frame)!, PICKER, 0, {
      top: 100,
      bottom: 0,
    });
    const mapKitCentre = { lat: shown.reported.latitude, lng: shown.reported.longitude };
    expect(metres(mapKitCentre, target)).toBeGreaterThan(30);
    expect(mapKitCentre.lat).toBeLessThan(target.lat);
  });

  it('with no bars and nothing covered, reports exactly what MapKit reports (a preview)', () => {
    const native = regionForZoom({ lat: 45.5017, lng: -73.5673 }, 15, PREVIEW)!;
    expect(mapRegionFromApple(native, PREVIEW, 0, PREVIEW.height / 2)).toEqual(
      mapRegionFromNative(native, PREVIEW),
    );
    const frame = modelFrame(PREVIEW, 0, NO_BARS);
    const asked = nativeRegionToShow({ lat: 45.5017, lng: -73.5673 }, 15, PREVIEW, 0, frame)!;
    expect(asked.latitude).toBeCloseTo(45.5017, 12);
    expect(mapKit(asked, PREVIEW, 0, 0).zoom).toBeCloseTo(15, 9);
  });
});

describe('Apple: planFitBounds with margins', () => {
  const montreal = { south: 45.4, north: 45.6, west: -73.8, east: -73.4 };

  it('keeps the box inside the uncovered part with its padding, at the zoom that fits it', () => {
    for (const covered of [0, 120, 419]) {
      for (const bars of [TAB_BARS, NO_BARS]) {
        const frame = modelFrame(IPHONE, covered, bars);
        const plan = planFitBounds(montreal, 40, IPHONE, covered, frame)!;
        // Never MapKit's own fit, whose edge padding may or may not add the margins.
        expect(plan.kind).toBe('region');
        if (plan.kind !== 'region') continue;
        const shown = realMapKit(plan.region, IPHONE, covered, bars);
        const top = shown.yOf(montreal.north);
        const bottom = shown.yOf(montreal.south);
        expect(top).toBeGreaterThanOrEqual(40 - 1e-6);
        expect(bottom).toBeLessThanOrEqual(IPHONE.height - covered - 40 + 1e-6);
        expect((top + bottom) / 2).toBeCloseTo((IPHONE.height - covered) / 2, 6);
        const pointsWide = (montreal.east - montreal.west) * perDegree(shown.zoom);
        expect(pointsWide).toBeLessThanOrEqual(IPHONE.width - 80 + 1e-6);
        // Tight in one direction: as large as the padding allows (MapKit did not zoom out).
        expect(
          Math.max(
            pointsWide / (IPHONE.width - 80),
            (bottom - top) / (IPHONE.height - covered - 80),
          ),
        ).toBeCloseTo(1, 6);
      }
    }
  });

  it('still stops at the zoom limit for a single place, and crosses the antimeridian', () => {
    const point = { south: 45.5, north: 45.5, west: -73.56, east: -73.56 };
    const frame = modelFrame(IPHONE, 419, TAB_BARS);
    const plan = planFitBounds(point, 40, IPHONE, 419, frame)!;
    expect(
      plan.kind === 'region' && realMapKit(plan.region, IPHONE, 419, TAB_BARS).zoom,
    ).toBeCloseTo(FIT_MAX_ZOOM, 9);
    const fiji = planFitBounds(
      { south: -19, north: -16, west: 177, east: -179 },
      20,
      IPHONE,
      419,
      frame,
    )!;
    expect(fiji.kind === 'region' && Math.abs(fiji.region.longitude)).toBeCloseTo(179, 6);
  });

  it('without any margin it is the plain fit it always was', () => {
    expect(planFitBounds(montreal, 40, PHONE, 0, null)).toEqual(planFitBounds(montreal, 40, PHONE));
    expect(planFitBounds(montreal, 40, PHONE)?.kind).toBe('coordinates');
  });
});

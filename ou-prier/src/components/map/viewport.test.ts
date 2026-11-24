import {
  insetOfView,
  needsRecentre,
  pointOnScreen,
  visibleCenter,
  type ViewRegion,
} from './viewport';

/** A 400×800 map around Montréal, as the page would report it at about zoom 15. */
const SIZE = { width: 400, height: 800 };
const REGION: ViewRegion = {
  center: { lat: 45.5, lng: -73.57 },
  bounds: { south: 45.488, north: 45.512, west: -73.5871, east: -73.5529 },
  zoom: 0,
};
// The zoom at which those bounds fill 800 points of height (256-point tiles).
const mercator = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
REGION.zoom = Math.log2(((800 / (mercator(45.512) - mercator(45.488))) * 2 * Math.PI) / 256);

describe('pointOnScreen', () => {
  it('puts the corners and the middle where they are', () => {
    const nw = pointOnScreen({ lat: 45.512, lng: -73.5871 }, REGION, SIZE);
    expect(nw.x).toBeCloseTo(0, 5);
    expect(nw.y).toBeCloseTo(0, 5);
    const se = pointOnScreen({ lat: 45.488, lng: -73.5529 }, REGION, SIZE);
    expect(se.x).toBeCloseTo(400, 5);
    expect(se.y).toBeCloseTo(800, 5);
    const middle = pointOnScreen({ lat: 45.5, lng: -73.57 }, REGION, SIZE);
    expect(middle.x).toBeCloseTo(200, 0);
    expect(middle.y).toBeCloseTo(400, 0);
  });

  it('copes with a view across the antimeridian', () => {
    const pacific: ViewRegion = {
      center: { lat: 0, lng: 180 },
      zoom: 8,
      bounds: { south: -1, north: 1, west: 179, east: -179 },
    };
    expect(pointOnScreen({ lat: 0, lng: -179.5 }, pacific, SIZE).x).toBeCloseTo(300, 5);
  });
});

describe('visibleCenter', () => {
  it('is the map centre when nothing covers the map', () => {
    expect(visibleCenter(REGION, SIZE, 0)).toBe(REGION.center);
  });

  it('is the middle of the uncovered part, north of the centre, under a sheet', () => {
    const shown = visibleCenter(REGION, SIZE, 400);
    const { y } = pointOnScreen(shown, REGION, SIZE);
    // The region's centre is the mercator middle of its bounds only approximately (45.5 here).
    expect(Math.abs(y - 200)).toBeLessThan(2);
    expect(shown.lat).toBeGreaterThan(45.5);
    expect(shown.lng).toBe(REGION.center.lng);
  });

  it('ignores nonsense', () => {
    expect(visibleCenter(REGION, { width: 0, height: 0 }, 100)).toEqual(REGION.center);
    expect(visibleCenter(REGION, SIZE, -50)).toEqual(REGION.center);
    expect(visibleCenter({ ...REGION, zoom: Number.NaN }, SIZE, 100)).toEqual(REGION.center);
  });
});

it('undoes exactly the offset the map page gives a centred target', () => {
  // The page centres a target T by moving the map centre inset/2 points south of it.
  const zoom = 15;
  const scale = (256 * 2 ** zoom) / (2 * Math.PI);
  const target = 45.5019;
  const centreLat =
    (Math.atan(Math.exp(mercator(target) - 179 / scale)) - Math.PI / 4) * (360 / Math.PI);
  const shown = visibleCenter(
    { ...REGION, zoom, center: { lat: centreLat, lng: -73.5674 } },
    SIZE,
    358,
  );
  expect(shown.lat).toBeCloseTo(target, 10);
});

describe('needsRecentre', () => {
  const at = (y: number, x = 200) => {
    // The point drawn at (x, y): found by walking the screen, to stay independent of the maths.
    const lat = 45.512 - (y / 800) * 0.024;
    const lng = -73.5871 + (x / 400) * 0.0342;
    return { lat, lng };
  };

  it('leaves a place that is already in the visible part where it is', () => {
    expect(needsRecentre(at(300), REGION, SIZE, 400, 100)).toBe(false);
    expect(needsRecentre(at(300, 10), REGION, SIZE, 400, 100)).toBe(false);
  });

  it('moves the map when the place would be under the sheet', () => {
    expect(needsRecentre(at(600), REGION, SIZE, 400, 100)).toBe(true);
    // Collapsed, the same place is in view.
    expect(needsRecentre(at(600), REGION, SIZE, 100, 100)).toBe(false);
  });

  it('moves the map when the place is under the controls at the top, or off the map', () => {
    expect(needsRecentre(at(120), REGION, SIZE, 400, 100)).toBe(true);
    expect(needsRecentre({ lat: 45.6, lng: -73.57 }, REGION, SIZE, 0, 0)).toBe(true);
    expect(needsRecentre({ lat: 45.5, lng: -73.4 }, REGION, SIZE, 0, 0)).toBe(true);
  });
});

describe('insetOfView', () => {
  it('uses the inset the map has now, not the one reported with an older view', () => {
    // Reported at half height (358), the sheet has since been collapsed (120).
    expect(insetOfView(358, 120)).toBe(120);
    expect(insetOfView(120, 358)).toBe(358);
    // Apple's map reports nothing: the current inset.
    expect(insetOfView(undefined, 200)).toBe(200);
  });

  it('keeps the first view, drawn before the inset reached the map, aimed at the whole map', () => {
    expect(insetOfView(0, 358)).toBe(0);
  });

  it('never gives a negative inset', () => {
    expect(insetOfView(undefined, -5)).toBe(0);
    expect(insetOfView(200, -5)).toBe(0);
  });
});

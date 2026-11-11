import {
  angleDelta,
  bearingDegrees,
  boundsAround,
  boundsCenter,
  boundsContain,
  boundsContainBounds,
  boundsWidthDeg,
  compassPoint,
  distanceMeters,
  isValidLatLng,
  normalizeLng,
  scaleBounds,
  snapBoundsOutward,
  walkingMinutes,
} from './geo';

const MONTREAL = { lat: 45.5019, lng: -73.5674 };
const PARIS = { lat: 48.8566, lng: 2.3522 };
const MAKKAH = { lat: 21.4225, lng: 39.8262 };

describe('distanceMeters', () => {
  it('is zero for the same point', () => {
    expect(distanceMeters(MONTREAL, MONTREAL)).toBe(0);
  });

  it('matches the known Montréal–Paris great-circle distance', () => {
    expect(distanceMeters(MONTREAL, PARIS) / 1000).toBeCloseTo(5503, -1);
  });

  it('measures one degree of latitude as about 111 km', () => {
    expect(distanceMeters({ lat: 0, lng: 0 }, { lat: 1, lng: 0 }) / 1000).toBeCloseTo(111.2, 0);
  });
});

describe('bearingDegrees', () => {
  it('points north, east, south and west', () => {
    expect(bearingDegrees({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(0);
    expect(bearingDegrees({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })).toBeCloseTo(90);
    expect(bearingDegrees({ lat: 0, lng: 0 }, { lat: -1, lng: 0 })).toBeCloseTo(180);
    expect(bearingDegrees({ lat: 0, lng: 0 }, { lat: 0, lng: -1 })).toBeCloseTo(270);
  });

  it('gives the qibla direction from Montréal (about 58.6° north-east)', () => {
    expect(bearingDegrees(MONTREAL, MAKKAH)).toBeCloseTo(58.6, 0);
  });
});

describe('bounds helpers', () => {
  it('builds a box that contains the centre and has the requested size', () => {
    const box = boundsAround(MONTREAL, 1000);
    expect(boundsContain(box, MONTREAL)).toBe(true);
    const height = distanceMeters(
      { lat: box.south, lng: MONTREAL.lng },
      { lat: box.north, lng: MONTREAL.lng },
    );
    const width = distanceMeters(
      { lat: MONTREAL.lat, lng: box.west },
      { lat: MONTREAL.lat, lng: box.east },
    );
    expect(height).toBeCloseTo(2000, -1);
    expect(width).toBeCloseTo(2000, -1);
  });

  it('handles boxes that cross the antimeridian', () => {
    const fiji = { lat: -17.7, lng: 179.9 };
    const box = boundsAround(fiji, 50_000);
    expect(box.west).toBeGreaterThan(box.east);
    expect(boundsContain(box, fiji)).toBe(true);
    expect(boundsContain(box, { lat: -17.7, lng: -179.9 })).toBe(true);
    expect(boundsContain(box, { lat: -17.7, lng: 0 })).toBe(false);
    expect(boundsWidthDeg(box)).toBeLessThan(2);
    expect(boundsCenter(box).lng).toBeCloseTo(179.9, 3);
  });

  it('scales around the centre', () => {
    const box = { south: 45, north: 46, west: -74, east: -73 };
    const bigger = scaleBounds(box, 2);
    expect(bigger).toEqual({ south: 44.5, north: 46.5, west: -74.5, east: -72.5 });
    expect(boundsCenter(bigger)).toEqual(boundsCenter(box));
  });

  it('tells whether a box lies inside another', () => {
    const outer = { south: 45, north: 46, west: -74, east: -73 };
    expect(boundsContainBounds(outer, { south: 45.2, north: 45.8, west: -73.8, east: -73.2 })).toBe(
      true,
    );
    expect(boundsContainBounds(outer, outer)).toBe(true);
    expect(boundsContainBounds(outer, { south: 45.2, north: 46.1, west: -73.8, east: -73.2 })).toBe(
      false,
    );
    expect(boundsContainBounds(outer, { south: 45.2, north: 45.8, west: -74.5, east: -73.2 })).toBe(
      false,
    );
    // A world-wide box whose corners happen to fall inside is still not contained.
    expect(boundsContainBounds(outer, { south: 45.2, north: 45.8, west: -73.2, east: -73.8 })).toBe(
      false,
    );
  });

  it('snaps a box outwards to a grid, hiding where exactly the viewer is', () => {
    const around = (lat: number, lng: number) =>
      snapBoundsOutward(
        { south: lat - 0.004, north: lat + 0.004, west: lng - 0.006, east: lng + 0.006 },
        0.05,
      );
    const box = around(45.5019, -73.5674);
    expect(box).toEqual({ south: 45.45, north: 45.55, west: -73.6, east: -73.55 });
    // Someone a kilometre away, in the same grid square, asks for exactly the same box.
    expect(around(45.5102, -73.5761)).toEqual(around(45.5119, -73.5822));
    // The original view is always inside the snapped one.
    const view = { south: 45.4981, north: 45.5057, west: -73.5734, east: -73.5614 };
    expect(boundsContainBounds(snapBoundsOutward(view, 0.05), view)).toBe(true);
    // A box already on the grid is unchanged.
    expect(
      snapBoundsOutward({ south: 45.45, north: 45.5, west: -73.6, east: -73.55 }, 0.05),
    ).toEqual({
      south: 45.45,
      north: 45.5,
      west: -73.6,
      east: -73.55,
    });
  });

  it('keeps snapped boxes valid at the edges of the world', () => {
    expect(
      snapBoundsOutward({ south: -89.99, north: 89.99, west: -179.99, east: 179.99 }, 0.05),
    ).toEqual({
      south: -90,
      north: 90,
      west: -180,
      east: 180,
    });
    const fiji = snapBoundsOutward(
      { south: -17.72, north: -17.68, west: 179.97, east: -179.97 },
      0.05,
    );
    expect(fiji.west).toBe(179.95);
    expect(fiji.east).toBe(-179.95);
    expect(boundsContain(fiji, { lat: -17.7, lng: 180 })).toBe(true);
  });

  it('never leaves the valid latitude range', () => {
    const box = boundsAround({ lat: 89.99, lng: 0 }, 100_000);
    expect(box.north).toBeLessThanOrEqual(90);
  });
});

describe('small helpers', () => {
  it('normalizes longitudes', () => {
    expect(normalizeLng(190)).toBe(-170);
    expect(normalizeLng(-190)).toBe(170);
    expect(normalizeLng(180)).toBe(180);
    expect(normalizeLng(-180)).toBe(-180);
    expect(normalizeLng(0)).toBe(0);
  });

  it('validates coordinates', () => {
    expect(isValidLatLng(MONTREAL)).toBe(true);
    expect(isValidLatLng({ lat: 91, lng: 0 })).toBe(false);
    expect(isValidLatLng({ lat: Number.NaN, lng: 0 })).toBe(false);
    expect(isValidLatLng({ lat: '45', lng: 0 })).toBe(false);
  });

  it('estimates walking time with a detour factor', () => {
    // 800 m in a straight line at 4.8 km/h with a 1.3 detour factor = 13 minutes.
    expect(walkingMinutes(800)).toBeCloseTo(13, 5);
    expect(walkingMinutes(0)).toBe(0);
    expect(walkingMinutes(-5)).toBe(0);
  });

  it('names compass points', () => {
    expect(compassPoint(0)).toBe('N');
    expect(compassPoint(58.6)).toBe('NE');
    expect(compassPoint(350)).toBe('N');
    expect(compassPoint(-90)).toBe('W');
    expect(compassPoint(225)).toBe('SW');
  });

  it('computes the shortest signed angle', () => {
    expect(angleDelta(350, 10)).toBe(20);
    expect(angleDelta(10, 350)).toBe(-20);
    expect(angleDelta(0, 180)).toBe(180);
    expect(angleDelta(90, 90)).toBe(0);
  });
});

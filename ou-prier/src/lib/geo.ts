/**
 * Small, dependency-free geographic helpers.
 * Everything works in WGS84 decimal degrees and metres.
 */

export type LatLng = { lat: number; lng: number };

/** A rectangle on the map. `west` may be greater than `east` when it crosses the antimeridian. */
export type Bounds = { south: number; west: number; north: number; east: number };

const EARTH_RADIUS_M = 6_371_008.8;
const DEG = Math.PI / 180;

export function isValidLatLng(p: { lat: unknown; lng: unknown }): p is LatLng {
  return (
    typeof p.lat === 'number' &&
    typeof p.lng === 'number' &&
    Number.isFinite(p.lat) &&
    Number.isFinite(p.lng) &&
    p.lat >= -90 &&
    p.lat <= 90 &&
    p.lng >= -180 &&
    p.lng <= 180
  );
}

/** Wraps a longitude into the [-180, 180) range. */
export function normalizeLng(lng: number): number {
  const wrapped = ((((lng + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && lng > 0 ? 180 : wrapped;
}

/** Great-circle distance in metres (haversine). */
export function distanceMeters(a: LatLng, b: LatLng): number {
  const dLat = (b.lat - a.lat) * DEG;
  const dLng = (b.lng - a.lng) * DEG;
  const lat1 = a.lat * DEG;
  const lat2 = b.lat * DEG;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing from `a` to `b`, in degrees clockwise from true north, in [0, 360). */
export function bearingDegrees(a: LatLng, b: LatLng): number {
  const lat1 = a.lat * DEG;
  const lat2 = b.lat * DEG;
  const dLng = (b.lng - a.lng) * DEG;
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (Math.atan2(y, x) / DEG + 360) % 360;
}

/** A bounding box that contains the circle of `radiusMeters` around `center`. */
export function boundsAround(center: LatLng, radiusMeters: number): Bounds {
  const dLat = radiusMeters / EARTH_RADIUS_M / DEG;
  const cosLat = Math.max(0.01, Math.cos(center.lat * DEG));
  const dLng = Math.min(180, dLat / cosLat);
  return {
    south: Math.max(-90, center.lat - dLat),
    north: Math.min(90, center.lat + dLat),
    west: normalizeLng(center.lng - dLng),
    east: normalizeLng(center.lng + dLng),
  };
}

export function boundsContain(bounds: Bounds, p: LatLng): boolean {
  if (p.lat < bounds.south || p.lat > bounds.north) return false;
  if (bounds.west <= bounds.east) return p.lng >= bounds.west && p.lng <= bounds.east;
  return p.lng >= bounds.west || p.lng <= bounds.east;
}

/** True when `inner` lies entirely inside `outer`. */
export function boundsContainBounds(outer: Bounds, inner: Bounds): boolean {
  return (
    boundsContain(outer, { lat: inner.south, lng: inner.west }) &&
    boundsContain(outer, { lat: inner.north, lng: inner.east }) &&
    boundsWidthDeg(inner) <= boundsWidthDeg(outer)
  );
}

export function boundsCenter(bounds: Bounds): LatLng {
  const lat = (bounds.south + bounds.north) / 2;
  const width = boundsWidthDeg(bounds);
  return { lat, lng: normalizeLng(bounds.west + width / 2) };
}

/** Width of the box in degrees of longitude, handling the antimeridian. */
export function boundsWidthDeg(bounds: Bounds): number {
  return bounds.west <= bounds.east ? bounds.east - bounds.west : bounds.east + 360 - bounds.west;
}

/** Grows (factor > 1) or shrinks a box around its centre. Never crosses the poles. */
export function scaleBounds(bounds: Bounds, factor: number): Bounds {
  const center = boundsCenter(bounds);
  const halfHeight = ((bounds.north - bounds.south) / 2) * factor;
  const halfWidth = Math.min(180, (boundsWidthDeg(bounds) / 2) * factor);
  return {
    south: Math.max(-90, center.lat - halfHeight),
    north: Math.min(90, center.lat + halfHeight),
    west: normalizeLng(center.lng - halfWidth),
    east: normalizeLng(center.lng + halfWidth),
  };
}

/**
 * Grows a box outwards to the lines of a fixed grid (`stepDeg` degrees). Two people standing
 * anywhere in the same grid square ask for the same box, so a server that receives it cannot
 * tell where inside the square they are.
 */
export function snapBoundsOutward(bounds: Bounds, stepDeg: number): Bounds {
  const round = (value: number) => Math.round(value * 1e6) / 1e6;
  const down = (value: number) => round(Math.floor(value / stepDeg + 1e-9) * stepDeg);
  const up = (value: number) => round(Math.ceil(value / stepDeg - 1e-9) * stepDeg);
  const south = Math.max(-90, down(bounds.south));
  const north = Math.min(90, up(bounds.north));
  const west = down(bounds.west);
  const east = up(bounds.east);
  // Snapping may have made the box as wide as the world: say so plainly.
  const crosses = bounds.west > bounds.east;
  const width = crosses ? east + 360 - west : east - west;
  if (width >= 360) return { south, north, west: -180, east: 180 };
  return { south, north, west: Math.max(-180, west), east: Math.min(180, east) };
}

/** Length of the box diagonal in metres — a cheap measure of "how zoomed out is this view". */
export function boundsDiagonalMeters(bounds: Bounds): number {
  return distanceMeters(
    { lat: bounds.south, lng: bounds.west },
    { lat: bounds.north, lng: bounds.east },
  );
}

/**
 * Walking time in minutes for a straight-line distance.
 * `detourFactor` accounts for streets not being straight lines (1.3 is a common urban value).
 */
export function walkingMinutes(
  straightLineMeters: number,
  speedKmh = 4.8,
  detourFactor = 1.3,
): number {
  if (!(straightLineMeters > 0) || !(speedKmh > 0)) return 0;
  const metersPerMinute = (speedKmh * 1000) / 60;
  return (straightLineMeters * detourFactor) / metersPerMinute;
}

const COMPASS_POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
export type CompassPoint = (typeof COMPASS_POINTS)[number];

/** Nearest of the eight compass points for a bearing in degrees. */
export function compassPoint(bearing: number): CompassPoint {
  const normalized = ((bearing % 360) + 360) % 360;
  return COMPASS_POINTS[Math.round(normalized / 45) % 8];
}

/** Smallest signed difference `to - from` between two angles, in (-180, 180]. */
export function angleDelta(from: number, to: number): number {
  const d = ((((to - from) % 360) + 540) % 360) - 180;
  return d === -180 ? 180 : d;
}

/** Rounds a coordinate to roughly 1 m — enough for a place, and avoids false precision. */
export function roundCoord(value: number): number {
  return Math.round(value * 1e5) / 1e5;
}

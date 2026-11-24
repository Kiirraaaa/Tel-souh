import { normalizeLng, type Bounds, type LatLng } from '@/lib/geo';

import type { MapRegion } from './types';

/**
 * Zoom levels ⇄ MapKit regions, as plain functions (tested in `region.test.ts`).
 *
 * The app speaks in Leaflet's terms: a centre and a zoom level, where zoom z shows the world
 * 256 · 2^z points wide (Web Mercator). Apple's map speaks in regions: a centre and the
 * latitude/longitude spans of the view. Both use the same Web Mercator projection, so the
 * conversion is exact once the size of the view (in points) is known:
 *
 * - longitude span = 360 · (width / 256) / 2^zoom;
 * - latitude span  = the latitudes at the top and bottom edges, which sit (height / width) ·
 *   longitude span apart in Mercator units around the centre (not simply a cosine: that
 *   approximation drifts at small zooms and high latitudes);
 * - zoom           = log2(360 · (width / 256) / longitude span).
 *
 * Every function returns `null` for input that cannot describe a map view (zero size, NaN,
 * spans ≤ 0): the caller then ignores the event instead of sending nonsense to the app.
 */

export type Size = { width: number; height: number };

/** MapKit's region, as react-native-maps sends and receives it. */
export type NativeRegion = {
  latitude: number;
  longitude: number;
  latitudeDelta: number;
  longitudeDelta: number;
};

/** Web Mercator stops here: beyond it the projection goes to infinity. */
export const MAX_MERCATOR_LAT = 85.05112878;
/** The zooms the Leaflet engine allows (3 … its tiles' maximum); MapKit gets the same floor. */
export const MIN_ZOOM = 3;
export const MAX_ZOOM = 20;
/** `fitBounds` never zooms in further than this (the Leaflet engine's limit too). */
export const FIT_MAX_ZOOM = 17;

const TILE = 256;
const DEG = Math.PI / 180;

const finite = (...values: number[]) => values.every((value) => Number.isFinite(value));

function validSize(size: Size | null | undefined): size is Size {
  return !!size && finite(size.width, size.height) && size.width > 0 && size.height > 0;
}

/** Wraps only what is out of range, so that ordinary longitudes come back exactly as given. */
const wrapLng = (lng: number) => (lng >= -180 && lng <= 180 ? lng : normalizeLng(lng));

const clampLat = (lat: number) => Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));

/** Latitude → Mercator y, in "degrees" (the same unit as longitude). */
function mercatorY(lat: number): number {
  const phi = clampLat(lat) * DEG;
  return Math.log(Math.tan(Math.PI / 4 + phi / 2)) / DEG;
}

function latitudeFromY(y: number): number {
  return (2 * Math.atan(Math.exp(y * DEG)) - Math.PI / 2) / DEG;
}

/** Longitude span of a view `width` points wide at `zoom`. */
export function longitudeDeltaForZoom(zoom: number, width: number): number | null {
  if (!finite(zoom, width) || width <= 0) return null;
  return (360 * (width / TILE)) / 2 ** zoom;
}

/** Zoom level of a view `width` points wide showing `longitudeDelta` degrees. */
export function zoomForLongitudeDelta(longitudeDelta: number, width: number): number | null {
  if (!finite(longitudeDelta, width) || longitudeDelta <= 0 || width <= 0) return null;
  return Math.log2((360 * (width / TILE)) / longitudeDelta);
}

/** The spans of a view of `size` centred at latitude `lat`, at `zoom`. */
export function deltasForZoom(
  zoom: number,
  lat: number,
  size: Size,
): { latitudeDelta: number; longitudeDelta: number } | null {
  if (!validSize(size) || !finite(lat)) return null;
  const longitudeDelta = longitudeDeltaForZoom(zoom, size.width);
  if (longitudeDelta == null || !(longitudeDelta > 0)) return null;
  const halfHeight = (longitudeDelta * (size.height / size.width)) / 2;
  const y = mercatorY(lat);
  const latitudeDelta = latitudeFromY(y + halfHeight) - latitudeFromY(y - halfHeight);
  if (!finite(latitudeDelta) || latitudeDelta <= 0) return null;
  return { latitudeDelta, longitudeDelta };
}

/** The MapKit region showing `center` at `zoom` in a view of `size` (for `initialRegion`, `flyTo`). */
export function regionForZoom(center: LatLng, zoom: number, size: Size): NativeRegion | null {
  if (!finite(center.lat, center.lng)) return null;
  const clampedZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
  const deltas = deltasForZoom(clampedZoom, center.lat, size);
  if (!deltas) return null;
  return {
    latitude: clampLat(center.lat),
    longitude: wrapLng(center.lng),
    latitudeDelta: Math.min(180, deltas.latitudeDelta),
    longitudeDelta: Math.min(360, deltas.longitudeDelta),
  };
}

/**
 * What the app is told when Apple's map stops moving: centre, zoom (from the longitude span
 * and the width) and the box on screen (centre ± span / 2, clamped and wrapped the way the
 * Leaflet engine reports it).
 */
export function mapRegionFromNative(
  region: Partial<NativeRegion> | null | undefined,
  size: Size | null | undefined,
): MapRegion | null {
  if (!region || !validSize(size)) return null;
  const { latitude, longitude, latitudeDelta, longitudeDelta } = region;
  if (
    typeof latitude !== 'number' ||
    typeof longitude !== 'number' ||
    typeof latitudeDelta !== 'number' ||
    typeof longitudeDelta !== 'number' ||
    !finite(latitude, longitude, latitudeDelta, longitudeDelta) ||
    latitudeDelta <= 0 ||
    longitudeDelta <= 0 ||
    latitude < -90 ||
    latitude > 90
  ) {
    return null;
  }
  const zoom = zoomForLongitudeDelta(longitudeDelta, size.width);
  if (zoom == null) return null;
  const lng = wrapLng(longitude);
  const whole = longitudeDelta >= 360;
  return {
    center: { lat: latitude, lng },
    zoom,
    bounds: {
      south: Math.max(-90, latitude - latitudeDelta / 2),
      north: Math.min(90, latitude + latitudeDelta / 2),
      west: whole ? -180 : wrapLng(lng - longitudeDelta / 2),
      east: whole ? 180 : wrapLng(lng + longitudeDelta / 2),
    },
  };
}

/** Same as `regionForZoom`, reported in the app's terms (the first region, sent at start). */
export function mapRegionForZoom(center: LatLng, zoom: number, size: Size): MapRegion | null {
  return mapRegionFromNative(regionForZoom(center, zoom, size), size);
}

export type FitPlan =
  | {
      kind: 'coordinates';
      coordinates: { latitude: number; longitude: number }[];
      edgePadding: { top: number; right: number; bottom: number; left: number };
    }
  | { kind: 'region'; region: NativeRegion };

/**
 * How to show `bounds` with `paddingPx` points of margin on every side.
 *
 * Normally MapKit's own fit (`fitToCoordinates` with the two corners and edge padding). Two
 * cases are computed here instead, as a plain region: a box so small that the fit would zoom
 * in past `FIT_MAX_ZOOM` (a single place), and a box crossing the antimeridian (its two
 * corners would be joined the long way round).
 */
export function planFitBounds(
  bounds: Bounds,
  paddingPx: number | undefined,
  size: Size | null | undefined,
): FitPlan | null {
  const { south, north, west, east } = bounds;
  if (!validSize(size) || !finite(south, north, west, east) || south > north) return null;
  if (south < -90 || north > 90 || Math.abs(west) > 180 || Math.abs(east) > 180) return null;
  const requested = paddingPx != null && Number.isFinite(paddingPx) ? paddingPx : 40;
  // Leave at least half of each dimension for the content, as Leaflet effectively does.
  const pad = Math.max(0, Math.min(requested, 200, size.width / 4, size.height / 4));

  const crosses = west > east;
  const width = crosses ? east + 360 - west : east - west;
  const innerWidth = size.width - 2 * pad;
  const innerHeight = size.height - 2 * pad;
  const yNorth = mercatorY(north);
  const ySouth = mercatorY(south);
  const zoomX = width > 0 ? Math.log2((360 * (innerWidth / TILE)) / width) : Infinity;
  const zoomY =
    yNorth - ySouth > 0 ? Math.log2((360 * (innerHeight / TILE)) / (yNorth - ySouth)) : Infinity;
  const zoom = Math.min(zoomX, zoomY);

  if (!crosses && zoom <= FIT_MAX_ZOOM) {
    return {
      kind: 'coordinates',
      coordinates: [
        { latitude: south, longitude: west },
        { latitude: north, longitude: east },
      ],
      edgePadding: { top: pad, right: pad, bottom: pad, left: pad },
    };
  }
  const center = {
    lat: latitudeFromY((yNorth + ySouth) / 2),
    lng: wrapLng(west + width / 2),
  };
  const region = regionForZoom(center, Math.min(zoom, FIT_MAX_ZOOM), size);
  return region ? { kind: 'region', region } : null;
}

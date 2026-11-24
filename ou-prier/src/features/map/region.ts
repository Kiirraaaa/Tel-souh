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

/* ------------------------------------------------------------------------------------------ */
/* A covered bottom: MapKit's layout margins                                                   */
/* ------------------------------------------------------------------------------------------ */

/**
 * What MapKit means by "region" once the map has a bottom margin (`mapPadding`, i.e. UIKit's
 * `layoutMargins`) is not written anywhere we can read. Two possibilities, and the engine
 * measures which one holds (`MarginBehaviour` in `apple-core.ts`):
 *
 * - `inner`: the region's centre is drawn in the middle of the part inside the margins (the
 *   uncovered part), and a region asked for is fitted into that part;
 * - `whole`: margins change nothing about regions; the centre is the middle of the whole view.
 *
 * The functions below convert in both directions under either one. The app's side of the
 * contract (`types.ts`) does not change: centre and bounds describe the WHOLE map, and
 * `coveredBottom` says how much of it the sheet covers, as the Leaflet engine reports it.
 */
export type MarginMode = 'inner' | 'whole';

/** Until measured: the documented purpose of layout margins is to keep content out of them. */
export const DEFAULT_MARGIN_MODE: MarginMode = 'inner';

/** As on the Leaflet page (`usableInset`): at least this much of the map stays uncovered. */
export const MIN_UNCOVERED = 80;

/**
 * Of the latitude span sent with a region, only this share of the uncovered height is asked
 * for: whichever part of the view MapKit fits a region into, the longitude span is then what
 * decides the zoom, so the zoom that comes back is the one asked for (no drift).
 */
export const LATITUDE_SLACK = 0.98;

/** The points covered at the bottom that count, for a view `height` points tall. */
export function usableInset(inset: number | null | undefined, height: number): number {
  if (typeof inset !== 'number' || !finite(inset, height) || !(inset > 0)) return 0;
  return Math.max(0, Math.min(inset, height - MIN_UNCOVERED));
}

/** Points per Mercator "degree" (the unit of `mercatorY`, and of longitude) at `zoom`. */
const pointsPerDegree = (zoom: number) => (TILE * 2 ** zoom) / 360;

/**
 * Where MapKit draws the centre of the region it reports, in points from the top of the view.
 * `inset` is the usable one.
 */
export function nativeCentreY(size: Size, inset: number, mode: MarginMode): number {
  return mode === 'inner' ? (size.height - inset) / 2 : size.height / 2;
}

/**
 * The region Apple's map reports, in the app's terms, while `inset` points are covered at the
 * bottom and MapKit behaves as `mode` says: centre and bounds of the WHOLE map (Web Mercator,
 * from the zoom and the view's height), the zoom unchanged (the longitude span across the
 * width is not affected by a bottom margin), and `coveredBottom` = the usable inset.
 *
 * With nothing covered this is exactly `mapRegionFromNative` (pick-mode and preview maps).
 */
export function mapRegionFromApple(
  region: Partial<NativeRegion> | null | undefined,
  size: Size | null | undefined,
  inset: number | null | undefined,
  mode: MarginMode,
): MapRegion | null {
  const base = mapRegionFromNative(region, size);
  if (!base || !validSize(size) || typeof region?.latitude !== 'number') return base;
  const covered = usableInset(inset, size.height);
  if (!(covered > 0)) return base;
  const perDegree = pointsPerDegree(base.zoom);
  // The whole map's centre is drawn at height / 2: that many points below the native centre.
  const below = size.height / 2 - nativeCentreY(size, covered, mode);
  const y = mercatorY(region.latitude) - below / perDegree;
  const half = size.height / 2 / perDegree;
  return {
    center: { lat: latitudeFromY(y), lng: base.center.lng },
    zoom: base.zoom,
    bounds: {
      ...base.bounds,
      south: Math.max(-90, latitudeFromY(y - half)),
      north: Math.min(90, latitudeFromY(y + half)),
    },
    coveredBottom: covered,
  };
}

/**
 * The region to ask MapKit for so that `center` is drawn in the middle of the uncovered part
 * of the view, at `zoom`, when MapKit behaves as `mode` says (`flyTo`, the initial region).
 *
 * - centre: `center` itself (`inner`), or the point `inset / 2` points south of it, which
 *   MapKit then draws in the middle of the whole view (`whole`);
 * - longitude span: the zoom's, across the width;
 * - latitude span: a little less than the uncovered height (`LATITUDE_SLACK`), so that the
 *   longitude decides the zoom under either behaviour.
 *
 * With nothing covered this is exactly `regionForZoom` (pick-mode and preview maps).
 */
export function nativeRegionToShow(
  center: LatLng,
  zoom: number,
  size: Size | null | undefined,
  inset: number | null | undefined,
  mode: MarginMode,
): NativeRegion | null {
  if (!validSize(size)) return null;
  const covered = usableInset(inset, size.height);
  if (!(covered > 0)) return regionForZoom(center, zoom, size);
  if (!finite(center.lat, center.lng, zoom)) return null;
  const clampedZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
  const longitudeDelta = longitudeDeltaForZoom(clampedZoom, size.width);
  if (longitudeDelta == null || !(longitudeDelta > 0)) return null;
  const perDegree = pointsPerDegree(clampedZoom);
  const below = size.height / 2 - nativeCentreY(size, covered, mode);
  // The native centre is drawn `below` points above the middle of the whole view, and the
  // target must be drawn at the middle of the uncovered part, `covered / 2` points above it.
  const y = mercatorY(center.lat) - (covered / 2 - below) / perDegree;
  const half = ((size.height - covered) * LATITUDE_SLACK) / 2 / perDegree;
  const latitude = clampLat(latitudeFromY(y));
  // A region is "centre ± span / 2" in degrees, and Mercator stretches the northern half: twice
  // the shorter side keeps the span inside the uncovered height however it is read.
  const latitudeDelta =
    2 * Math.min(latitude - latitudeFromY(y - half), latitudeFromY(y + half) - latitude);
  if (!finite(latitudeDelta) || !(latitudeDelta > 0)) return null;
  return {
    latitude,
    longitude: wrapLng(center.lng),
    latitudeDelta: Math.min(180, latitudeDelta),
    longitudeDelta: Math.min(360, longitudeDelta),
  };
}

export type FitPlan =
  | {
      kind: 'coordinates';
      coordinates: { latitude: number; longitude: number }[];
      edgePadding: { top: number; right: number; bottom: number; left: number };
    }
  | { kind: 'region'; region: NativeRegion };

/**
 * How to show `bounds` with `paddingPx` points of margin on every side, above the `inset`
 * points covered at the bottom (MapKit behaving as `mode` says).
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
  inset: number | null | undefined = 0,
  mode: MarginMode = DEFAULT_MARGIN_MODE,
): FitPlan | null {
  const { south, north, west, east } = bounds;
  if (!validSize(size) || !finite(south, north, west, east) || south > north) return null;
  if (south < -90 || north > 90 || Math.abs(west) > 180 || Math.abs(east) > 180) return null;
  const covered = usableInset(inset, size.height);
  const uncovered = size.height - covered;
  const requested = paddingPx != null && Number.isFinite(paddingPx) ? paddingPx : 40;
  // Leave at least half of each dimension for the content, as Leaflet effectively does.
  const pad = Math.max(0, Math.min(requested, 200, size.width / 4, uncovered / 4));

  const crosses = west > east;
  const width = crosses ? east + 360 - west : east - west;
  const innerWidth = size.width - 2 * pad;
  const innerHeight = uncovered - 2 * pad;
  const yNorth = mercatorY(north);
  const ySouth = mercatorY(south);
  const zoomX = width > 0 ? Math.log2((360 * (innerWidth / TILE)) / width) : Infinity;
  const zoomY =
    yNorth - ySouth > 0 ? Math.log2((360 * (innerHeight / TILE)) / (yNorth - ySouth)) : Infinity;
  const zoom = Math.min(zoomX, zoomY);

  // With a covered bottom, never MapKit's own fit: whether `setVisibleMapRect:edgePadding:`
  // adds the layout margins to the edge padding is not written anywhere we can read (the
  // box could be padded twice, or not kept out of the covered part). The region is computed
  // here instead and goes through the same measured conversion as `flyTo`.
  if (covered > 0) {
    const center = {
      lat: latitudeFromY((yNorth + ySouth) / 2),
      lng: wrapLng(west + width / 2),
    };
    const region = nativeRegionToShow(center, Math.min(zoom, FIT_MAX_ZOOM), size, covered, mode);
    return region ? { kind: 'region', region } : null;
  }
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

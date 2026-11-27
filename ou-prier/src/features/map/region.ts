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
/* Apple's map: MapKit's layout margins, the system's bars, a covered bottom                   */
/* ------------------------------------------------------------------------------------------ */

/**
 * How MapKit places a region in its view (react-native-maps 1.29.11, `AIRMap setMapPadding:`
 * only sets UIKit's `layoutMargins`; read in the library's native code):
 *
 * - UIKit ADDS the view's safe-area insets to the layout margins (`insetsLayoutMarginsFromSafeArea`,
 *   true by default, untouched by the library). A full-screen map's safe area is what the
 *   system's bars cover (status bar or a transparent header at the top; tab bar and home
 *   indicator at the bottom). The first screenshot from an iPhone showed it: with
 *   `mapPadding.bottom` = all that the sheet covered (bar included), Apple's logo sat the
 *   bar's height above the sheet.
 * - MapKit draws the centre of its region in the middle of what lies inside the margins, fits
 *   a region asked for into that part, and keeps its logo and Legal link inside it.
 *
 * So the screens say what the bars cover (`SystemBars`), the bottom given to MapKit is only
 * what the sheet covers BEYOND the bar (`mapKitPadding`), and every conversion takes the
 * height at which MapKit draws its centre (`centreY`): modelled here (`modelFrame`), corrected
 * per map by a measurement (`CentreTracker` in `apple-core.ts`).
 *
 * The app's side of the contract (`types.ts`) does not change: centre and bounds describe the
 * WHOLE map, and `coveredBottom` says how much of it the sheet covers, as the Leaflet engine
 * reports it. A target (`flyTo`, the initial centre) is drawn in the middle of the uncovered
 * part — which, in pick mode (nothing covered), is the middle of the view, where the pin's tip
 * is drawn: the reported centre is then the point under the tip.
 */

/** Points of a map view that lie under the system's bars, at its top and at its bottom. */
export type SystemBars = { top: number; bottom: number };

export const NO_BARS: SystemBars = { top: 0, bottom: 0 };

/** As on the Leaflet page (`usableInset`): at least this much of the map stays uncovered. */
export const MIN_UNCOVERED = 80;

/**
 * Of the height MapKit fits a region into, only this share is asked for as latitude span:
 * whatever error the model or the measurement makes about that height (up to half of it),
 * the longitude span is then what decides the zoom, so the zoom that comes back is exactly
 * the one asked for (no drift at every `flyTo`).
 */
export const LATITUDE_SLACK = 0.5;

/** The points covered at the bottom that count, for a view `height` points tall. */
export function usableInset(inset: number | null | undefined, height: number): number {
  if (typeof inset !== 'number' || !finite(inset, height) || !(inset > 0)) return 0;
  return Math.max(0, Math.min(inset, height - MIN_UNCOVERED));
}

/** Bars that can describe a view `height` points tall: finite, ≥ 0, each at most half of it. */
export function sanitizeBars(bars: Partial<SystemBars> | null | undefined, height: number) {
  const clean = (value: unknown) =>
    typeof value === 'number' && finite(value, height) && value > 0
      ? Math.min(value, Math.max(0, height / 2))
      : 0;
  return { top: clean(bars?.top), bottom: clean(bars?.bottom) };
}

/**
 * What of the covered part MapKit is told about, in a view `height` points tall. Its margins
 * (the top bar included) always leave it `MIN_UNCOVERED` points to draw into: a sheet at full
 * height hides the map anyway, and margins that nearly meet are not something to try on MapKit
 * (`usableInset` alone would leave it 80 points minus the top bar: about 20 on an iPhone).
 */
function marginCovered(covered: number, bars: SystemBars, height: number): number {
  return Math.max(0, Math.min(covered, height - Math.max(0, bars.top) - MIN_UNCOVERED));
}

/**
 * The bottom margin given to MapKit (`mapPadding.bottom`): what the sheet covers beyond the
 * bottom bar, which UIKit already counts. 419 covered, 83 under the bars → 336; a collapsed
 * sheet lower than the bar → 0; a sheet at full height → no more than `marginCovered` allows.
 */
export function mapKitPadding(covered: number, bars: SystemBars, height: number): number {
  if (!finite(covered, bars.top, bars.bottom, height)) return 0;
  return Math.max(0, marginCovered(covered, bars, height) - Math.max(0, bars.bottom));
}

/** Where MapKit draws the centre of its region, and the height it fits a region into. */
export type MapKitFrame = {
  /** Points from the top of the view. */
  centreY: number;
  /** Height of the part inside MapKit's margins. */
  fitHeight: number;
};

/**
 * What the margins above predict for a view of `size` with `covered` usable points under the
 * sheet: margins `bars.top` at the top and `padding + bars.bottom` = max(covered, bars.bottom)
 * at the bottom (covered as MapKit is told, see `marginCovered`).
 */
export function modelFrame(size: Size, covered: number, bars: SystemBars): MapKitFrame {
  const bottom = Math.max(marginCovered(covered, bars, size.height), bars.bottom);
  return {
    centreY: (bars.top + size.height - bottom) / 2,
    fitHeight: Math.max(1, size.height - bars.top - bottom),
  };
}

/**
 * What a measurement says beyond the padding in force: k = 2·Y − H + padding, i.e. what the
 * bars add at the top minus what they add at the bottom (`bars.top − bars.bottom` in the
 * model). If margins simply add up it is the same for any padding, so a Y measured with one
 * padding predicts the Y for another (`centreYFromK`).
 */
export function kFromCentreY(centreY: number, size: Size, padding: number): number {
  return 2 * centreY - size.height + padding;
}

export function centreYFromK(k: number, size: Size, padding: number): number {
  return (k + size.height - padding) / 2;
}

/** Where a target is drawn: the middle of the part the sheet leaves uncovered. */
export function targetY(size: Size, covered: number): number {
  return (size.height - covered) / 2;
}

/** Points per Mercator "degree" (the unit of `mercatorY`, and of longitude) at `zoom`. */
const pointsPerDegree = (zoom: number) => (TILE * 2 ** zoom) / 360;

/**
 * The region Apple's map reports, in the app's terms, while MapKit draws its centre at
 * `centreY` and `covered` points are covered at the bottom: centre and bounds of the WHOLE map
 * (the centre is the point drawn at mid-height — under the pin's tip in pick mode), the zoom
 * unchanged (a longitude span across the whole width is not affected by top or bottom
 * margins), and `coveredBottom` = the usable inset when there is one.
 *
 * With the centre drawn at mid-height and nothing covered this is exactly
 * `mapRegionFromNative` (a preview map).
 */
export function mapRegionFromApple(
  region: Partial<NativeRegion> | null | undefined,
  size: Size | null | undefined,
  inset: number | null | undefined,
  centreY: number,
): MapRegion | null {
  const base = mapRegionFromNative(region, size);
  if (!base || !validSize(size) || typeof region?.latitude !== 'number') return base;
  const covered = usableInset(inset, size.height);
  const y0 = Number.isFinite(centreY) ? centreY : size.height / 2;
  if (!(covered > 0) && Math.abs(y0 - size.height / 2) < 1e-9) return base;
  const perDegree = pointsPerDegree(base.zoom);
  // Screen y grows downwards, Mercator y northwards: the point drawn at mid-height.
  const y = mercatorY(region.latitude) + (y0 - size.height / 2) / perDegree;
  const half = size.height / 2 / perDegree;
  const out: MapRegion = {
    center: { lat: latitudeFromY(y), lng: base.center.lng },
    zoom: base.zoom,
    bounds: {
      ...base.bounds,
      south: Math.max(-90, latitudeFromY(y - half)),
      north: Math.min(90, latitudeFromY(y + half)),
    },
  };
  if (covered > 0) out.coveredBottom = covered;
  return out;
}

/**
 * The region to ask MapKit for so that `center` is drawn in the middle of the uncovered part
 * of the view (`targetY`), at `zoom`, when MapKit draws its centre at `frame.centreY`
 * (`flyTo`, the initial region; in pick mode: under the pin's tip).
 *
 * - centre: the point that lies `targetY − centreY` points north of `center` at that zoom;
 * - longitude span: the zoom's, across the width;
 * - latitude span: `LATITUDE_SLACK` of the height MapKit fits into, so that the longitude
 *   decides the zoom even if that height is not quite what the model says.
 */
export function nativeRegionToShow(
  center: LatLng,
  zoom: number,
  size: Size | null | undefined,
  inset: number | null | undefined,
  frame: MapKitFrame,
): NativeRegion | null {
  if (!validSize(size)) return null;
  if (!finite(center.lat, center.lng, zoom, frame.centreY, frame.fitHeight)) return null;
  const covered = usableInset(inset, size.height);
  const clampedZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
  const longitudeDelta = longitudeDeltaForZoom(clampedZoom, size.width);
  if (longitudeDelta == null || !(longitudeDelta > 0)) return null;
  const perDegree = pointsPerDegree(clampedZoom);
  // MapKit draws its centre at centreY; the target must be drawn at targetY.
  const y = mercatorY(center.lat) - (frame.centreY - targetY(size, covered)) / perDegree;
  const half = (Math.max(1, frame.fitHeight) * LATITUDE_SLACK) / 2 / perDegree;
  const latitude = clampLat(latitudeFromY(y));
  // A region is "centre ± span / 2" in degrees, and Mercator stretches the northern half: twice
  // the shorter side keeps the span inside the asked height however it is read.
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
 * points covered at the bottom.
 *
 * Without margins of any kind (`frame` null and nothing covered), MapKit's own fit
 * (`fitToCoordinates` with the two corners and edge padding), except for a box so small that
 * the fit would zoom in past `FIT_MAX_ZOOM` (a single place) or one crossing the antimeridian
 * (its corners would be joined the long way round): then a plain region.
 *
 * With margins (a covered bottom, or bars: `frame` given), never MapKit's own fit: whether
 * `setVisibleMapRect:edgePadding:` adds the layout margins (and the safe area) to the edge
 * padding is not in the library's code. The region is computed here and goes through the same
 * conversion as `flyTo`, at the zoom that fits the box in the uncovered part.
 */
export function planFitBounds(
  bounds: Bounds,
  paddingPx: number | undefined,
  size: Size | null | undefined,
  inset: number | null | undefined = 0,
  frame: MapKitFrame | null = null,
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
  const center = {
    lat: latitudeFromY((yNorth + ySouth) / 2),
    lng: wrapLng(west + width / 2),
  };

  const margins = frame ?? (covered > 0 ? modelFrame(size, covered, NO_BARS) : null);
  if (margins) {
    const region = nativeRegionToShow(center, Math.min(zoom, FIT_MAX_ZOOM), size, covered, margins);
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
  const region = regionForZoom(center, Math.min(zoom, FIT_MAX_ZOOM), size);
  return region ? { kind: 'region', region } : null;
}

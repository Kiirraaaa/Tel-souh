import type { LatLng } from '@/lib/geo';

/**
 * Where things are on the map's screen, from the region the map reports (its whole area,
 * centre and bounds) and the part a sheet covers at the bottom. Web Mercator, the projection
 * of both map engines. Plain functions, unit-tested (`viewport.test.ts`).
 */

export type ViewRegion = {
  center: LatLng;
  zoom: number;
  bounds: { south: number; north: number; west: number; east: number };
};
export type ViewSize = { width: number; height: number };

const mercatorY = (lat: number) => {
  const clamped = Math.max(-85.0511, Math.min(85.0511, lat));
  return Math.log(Math.tan(Math.PI / 4 + (clamped * Math.PI) / 360));
};
const latitudeOf = (y: number) => (Math.atan(Math.exp(y)) - Math.PI / 4) * (360 / Math.PI);

/** The screen point (in points, from the map's top left) where `point` is drawn. */
export function pointOnScreen(point: LatLng, region: ViewRegion, size: ViewSize) {
  const { south, north, west } = region.bounds;
  let { east } = region.bounds;
  if (east < west) east += 360; // the view crosses the antimeridian
  let lng = point.lng;
  if (lng < west) lng += 360;
  const top = mercatorY(north);
  const span = top - mercatorY(south);
  return {
    x: east > west ? ((lng - west) / (east - west)) * size.width : size.width / 2,
    y: span > 0 ? ((top - mercatorY(point.lat)) / span) * size.height : size.height / 2,
  };
}

/**
 * The middle of the part of the map that the sheet leaves visible: `bottomInset / 2` points
 * north of the map's centre, at the region's zoom (256-point tiles, as both engines use). It
 * mirrors how the map page aims `flyTo` above the sheet, so a place centred there comes back
 * exactly; with nothing covered it is the region's own centre.
 */
export function visibleCenter(region: ViewRegion, size: ViewSize, bottomInset: number): LatLng {
  const inset = Math.max(0, Math.min(bottomInset, size.height));
  if (!(inset > 0) || !Number.isFinite(region.zoom)) return region.center;
  const pointsPerUnit = (256 * 2 ** region.zoom) / (2 * Math.PI);
  const y = mercatorY(region.center.lat) + inset / 2 / pointsPerUnit;
  return { lat: latitudeOf(y), lng: region.center.lng };
}

/**
 * The inset to use with `visibleCenter` for the view the map last reported, given the inset
 * the map has now (`current`) and the one it reported with that view (`reported`, when the
 * engine says).
 *
 * The sheet covers `current` points now, whatever it covered when the view was reported: the
 * sheet can move without the map moving, so the reported value is stale as soon as it has.
 * One exception: a view reported with nothing covered (`0`) while something is covered now is
 * the very first view, drawn before the inset reached the map (it is not reported again until
 * the map moves). That view was aimed at the whole map — its centre is where the map was told
 * to open, usually the person's position — so its middle is the region's own centre.
 */
export function insetOfView(reported: number | undefined, current: number): number {
  if (reported === 0) return 0;
  return Math.max(0, current);
}

/**
 * Whether the map must move to show `point` once the sheet covers `bottomInset` points: true
 * when it would sit under the sheet, under the controls at the top (`topClear`: where the map
 * is free again), or off the map. A place the user just tapped is usually in view already, and
 * then the map stays still.
 */
export function needsRecentre(
  point: LatLng,
  region: ViewRegion,
  size: ViewSize,
  bottomInset: number,
  topClear: number,
): boolean {
  const { x, y } = pointOnScreen(point, region, size);
  // A pin is drawn above its point: it needs about 44 pt of room over it.
  const PIN = 44;
  const bottom = size.height - Math.max(0, bottomInset) - 8;
  return x < 0 || x > size.width || y < topClear + PIN || y > bottom;
}

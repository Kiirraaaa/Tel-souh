import { centreYFromK, kFromCentreY, modelFrame, type Size, type SystemBars } from './region';

/**
 * The decisions of the Apple map engine that do not need a phone, without React (tested in
 * `apple-core.test.ts`). `AppleMap.tsx` is the thin shell that feeds them MapKit's events.
 */

/**
 * Holds commands until the map is ready, then runs them in order; afterwards runs them at
 * once. Used for the imperative handle (`flyTo`, `fitBounds` called before `onReady`).
 */
export class ReadyQueue<T> {
  private isReady = false;
  private pending: T[] = [];

  constructor(
    private run: (item: T) => void,
    private limit = 20,
  ) {}

  get ready(): boolean {
    return this.isReady;
  }

  /** The commands still waiting (oldest first), e.g. to hand them to another engine. */
  get waiting(): readonly T[] {
    return this.pending;
  }

  setRunner(run: (item: T) => void): void {
    this.run = run;
  }

  dispatch(item: T): void {
    if (this.isReady) {
      this.run(item);
      return;
    }
    this.pending.push(item);
    // Only the latest moves matter; an endless backlog would replay stale ones.
    if (this.pending.length > this.limit) this.pending.splice(0, this.pending.length - this.limit);
  }

  markReady(): void {
    if (this.isReady) return;
    this.isReady = true;
    for (const item of this.pending.splice(0)) this.run(item);
  }
}

/** Taps closer together than this are one tap seen twice. */
export const MARKER_TAP_DEDUPE_MS = 350;
/** A map tap this soon after a marker tap is the same finger: it is not a tap on the map. */
export const MAP_TAP_AFTER_MARKER_MS = 600;

/**
 * Makes each tap count once, and in the right place.
 *
 * In react-native-maps 1.29 on iOS a tap on a marker reaches JavaScript up to three ways:
 * the map's direct `onMarkerPress`; the marker's own `onPress`, which is a *bubbling* event
 * and so also reaches the map's `onPress` (with `action: 'marker-press'`) unless the marker
 * sets `stopPropagation`; and, depending on how UIKit resolves the two tap recognisers, the
 * map's own tap handler. `AppleMap` listens to `onMarkerPress` only, sets `stopPropagation`,
 * and asks this filter about every map tap.
 */
export class PressFilter {
  private lastMarkerId: string | null = null;
  private lastMarkerAt = Number.NEGATIVE_INFINITY;

  /** A marker tap: forward it unless it repeats the one just seen. */
  marker(id: string, now: number): boolean {
    const repeat = id === this.lastMarkerId && now - this.lastMarkerAt < MARKER_TAP_DEDUPE_MS;
    this.lastMarkerId = id;
    this.lastMarkerAt = now;
    return !repeat;
  }

  /** A map tap: forward it unless it is (or follows closely) a marker tap. */
  map(now: number, nativeEvent?: { action?: unknown; id?: unknown } | null): boolean {
    if (nativeEvent?.action === 'marker-press') return false;
    if (typeof nativeEvent?.id === 'string' && nativeEvent.id) return false;
    return now - this.lastMarkerAt >= MAP_TAP_AFTER_MARKER_MS;
  }
}

/** What MapKit currently shows as selected: a marker id and the marker instance it was shown on. */
export type ShownSelection = { id: string | null; instance: unknown };

/**
 * Keeps MapKit's own selection (which draws the selected pin above the others; a balloon also
 * grows) in step with the app's `selectedId`.
 *
 * The app owns the selection. MapKit selects a marker by itself when it is tapped (before the
 * app has answered) and deselects it when the background is tapped. So, after each render:
 * - the marker shown as selected before, if it is no longer the app's choice, is deselected;
 * - a marker that was just tapped but that the app did not choose is deselected too;
 * - the app's choice is selected when it changed, or when its marker is a new instance (it
 *   was removed and added back, which loses MapKit's selection), or right after a tap.
 */
export function planSelection(
  shown: ShownSelection,
  next: { id: string | null; instance: unknown },
  tappedId: string | null,
): { deselect: string[]; select: string | null } {
  const deselect: string[] = [];
  if (shown.id && shown.id !== next.id) deselect.push(shown.id);
  if (tappedId && tappedId !== next.id && !deselect.includes(tappedId)) deselect.push(tappedId);
  let select: string | null = null;
  if (next.id && next.instance != null) {
    const changed = shown.id !== next.id || shown.instance !== next.instance;
    if (changed || tappedId !== null) select = next.id;
  }
  return { deselect, select };
}

/** A programmatic move that has not started within this time is considered dropped. */
export const PROGRAMMATIC_GRACE_MS = 1500;

/**
 * Tells moves made by a finger from moves made by the app (`flyTo`, `fitBounds`), for the
 * pick-mode pin: it lifts during every move, and settles with a haptic only after a gesture.
 *
 * Apple's map does not say whether a move is a gesture (react-native-maps' `isGesture` is
 * Google-only), so the engine says when it starts one itself.
 */
export class MoveTracker {
  private programmaticAt = Number.NEGATIVE_INFINITY;
  private moving = false;
  private gesture = false;

  /** The engine is about to move the map itself. */
  programmatic(now: number): void {
    this.programmaticAt = now;
  }

  /** `onRegionChangeStart`. Returns true when the pin should lift. */
  start(now: number, ready: boolean): boolean {
    const programmatic = now - this.programmaticAt < PROGRAMMATIC_GRACE_MS;
    if (!this.moving) this.gesture = ready && !programmatic;
    else if (ready && !programmatic) this.gesture = true;
    this.moving = true;
    return true;
  }

  /** `onRegionChangeComplete`. Says whether the pin settles, and whether with a haptic. */
  complete(): { settle: boolean; haptic: boolean } {
    const wasMoving = this.moving;
    const haptic = wasMoving && this.gesture;
    this.moving = false;
    this.gesture = false;
    this.programmaticAt = Number.NEGATIVE_INFINITY;
    return { settle: wasMoving, haptic };
  }
}

/**
 * Regions that arrive before the engine has told the app it is ready are held (the app is
 * promised `onReady` first, then a region); at that moment the latest one is sent, or the
 * region computed from the initial centre and zoom when MapKit has not reported one yet.
 */
export class RegionGate<R> {
  private isReady = false;
  private held: R | null = null;

  /** A region from the map: returns it when it may be sent now. */
  offer(region: R): R | null {
    if (this.isReady) return region;
    this.held = region;
    return null;
  }

  /** The engine is ready: returns the first region to send. */
  open(fallback: R | null): R | null {
    this.isReady = true;
    const first = this.held ?? fallback;
    this.held = null;
    return first;
  }
}

/**
 * Apple's map has no clustering in react-native-maps, and every marker is a native view: past
 * this many, only the markers nearest the middle of the view are drawn (MapKit also hides
 * colliding pins by itself). The selected marker is always kept.
 */
export const APPLE_MAX_MARKERS = 500;

type MarkerLike = { id: string; lat: number; lng: number };

/**
 * The markers Apple's map draws: valid coordinates only, one per id (the first one wins, as in
 * the Leaflet page), and at most `max`, nearest `center` first when there are more.
 */
export function prepareMarkers<M extends MarkerLike>(
  markers: readonly M[],
  options: { center: { lat: number; lng: number } | null; selectedId: string | null; max?: number },
): M[] {
  const max = options.max ?? APPLE_MAX_MARKERS;
  const seen = new Set<string>();
  const valid: M[] = [];
  for (const marker of markers) {
    if (!marker || typeof marker.id !== 'string' || !marker.id || seen.has(marker.id)) continue;
    const { lat, lng } = marker;
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      Math.abs(lat) > 90 ||
      Math.abs(lng) > 180
    ) {
      continue;
    }
    seen.add(marker.id);
    valid.push(marker);
  }
  if (valid.length <= max) return valid;

  const center = options.center;
  const scale = center ? Math.cos((center.lat * Math.PI) / 180) : 1;
  const distance = (marker: MarkerLike) => {
    if (!center) return 0;
    const dLng = Math.abs(marker.lng - center.lng);
    const x = Math.min(dLng, 360 - dLng) * scale;
    const y = marker.lat - center.lat;
    return x * x + y * y;
  };
  const ranked = valid
    .map((marker, index) => ({ marker, index, d: distance(marker) }))
    .sort((a, b) => a.d - b.d || a.index - b.index);
  const kept = ranked.slice(0, max).map((entry) => entry.marker);
  if (options.selectedId && !kept.some((marker) => marker.id === options.selectedId)) {
    const selected = valid.find((marker) => marker.id === options.selectedId);
    if (selected) kept[kept.length - 1] = selected;
  }
  return kept;
}

/** Two readings of where MapKit draws its centre agree when this close (points). */
export const CENTRE_PROBE_TOLERANCE = 2;
/** Agreeing readings needed before one is used. */
export const CENTRE_PROBE_AGREEMENTS = 2;
/** A correction smaller than this (points) is not worth saying the region again. */
export const CENTRE_JUMP = 0.5;

const paddingKey = (padding: number) => Math.round(padding * 100) / 100;

/**
 * Where MapKit draws the centre of its region, for ONE map (the tab's map, the picker and a
 * preview have different bars, so nothing is shared between them).
 *
 * After a region change, `pointForCoordinate(reported centre)` says where it is drawn. A
 * valid reading (on the vertical middle line, taken with the padding still in force) gives the
 * real Y for that padding, and the constant k = 2·Y − H + padding (see `kFromCentreY`). The Y
 * used is, in this order: the one measured for the current padding; else the one predicted
 * from the latest k; else the model (`modelFrame`). A reading is only used once another one
 * agrees with it (one stray reading never decides), and a change of size or of bars forgets
 * everything measured.
 */
export class CentreTracker {
  private key = '';
  private measured = new Map<number, number>();
  private pending: { padding: number; y: number; count: number } | null = null;
  private k: number | null = null;

  private sync(size: Size, bars: SystemBars): void {
    const key = `${size.width}x${size.height}|${bars.top}|${bars.bottom}`;
    if (key === this.key) return;
    this.key = key;
    this.measured.clear();
    this.pending = null;
    this.k = null;
  }

  /** The Y to convert with now. `covered` is the usable inset, `padding` MapKit's margin. */
  centreY(size: Size, bars: SystemBars, padding: number, covered: number): number {
    this.sync(size, bars);
    const measured = this.measured.get(paddingKey(padding));
    if (measured != null) return measured;
    if (this.k != null) return centreYFromK(this.k, size, padding);
    return modelFrame(size, covered, bars).centreY;
  }

  /** True once the Y for this padding was measured: no need to measure it again. */
  known(size: Size, bars: SystemBars, padding: number): boolean {
    this.sync(size, bars);
    return this.measured.has(paddingKey(padding));
  }

  /**
   * A reading: `point` is where MapKit says it draws the centre it just reported, taken with
   * `padding` in force. Returns true when the Y to convert with moved by more than
   * `CENTRE_JUMP` (the region should be said again); false otherwise, including when the
   * measurement only confirms the model.
   */
  observe(
    point: { x?: unknown; y?: unknown } | null | undefined,
    size: Size,
    bars: SystemBars,
    padding: number,
    covered: number,
  ): boolean {
    this.sync(size, bars);
    if (!point) return false;
    const { x, y } = point;
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x + y)) return false;
    // Off the vertical middle line: the map moved in the meantime, the reading says nothing.
    if (Math.abs(x - size.width / 2) > 2) return false;
    if (!(y > 0 && y < size.height)) return false;
    const key = paddingKey(padding);
    const pending = this.pending;
    if (pending && pending.padding === key && Math.abs(pending.y - y) <= CENTRE_PROBE_TOLERANCE) {
      pending.y = (pending.y * pending.count + y) / (pending.count + 1);
      pending.count += 1;
    } else {
      this.pending = { padding: key, y, count: 1 };
    }
    const current = this.pending!;
    if (current.count < CENTRE_PROBE_AGREEMENTS) return false;
    const before = this.centreY(size, bars, padding, covered);
    this.measured.set(key, current.y);
    this.k = kFromCentreY(current.y, size, padding);
    this.pending = null;
    return Math.abs(current.y - before) > CENTRE_JUMP;
  }
}

/**
 * Apple's own points of interest kept on the map (`pointsOfInterestFilter`): only what helps
 * people find their way or is where prayer rooms usually are. Everything else (shops,
 * restaurants, cinemas, landmarks…) is hidden, so that the app's places stand out.
 *
 * The strings are the keys of `AIRMap getCategoriesFromStrings:` (react-native-maps 1.29.11,
 * case-sensitive; a test reads them from the native file). An unknown string is only logged
 * and skipped there; a list with no known string at all would leave every category shown.
 */
export const APPLE_POI_CATEGORIES = [
  'publicTransport',
  'park',
  'nationalPark',
  'airport',
  'hospital',
  'university',
] as const;

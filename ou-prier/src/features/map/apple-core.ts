import { DEFAULT_MARGIN_MODE, nativeCentreY, type MarginMode, type Size } from './region';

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
 * Keeps MapKit's own selection (the balloon that grows) in step with the app's `selectedId`.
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

/** Below this many covered points the two behaviours are too close to tell apart. */
export const MARGIN_PROBE_MIN_INSET = 60;
/** Agreeing measurements needed before the answer is kept. */
export const MARGIN_PROBE_AGREEMENTS = 2;

/**
 * Which of the two behaviours (`MarginMode`, see `region.ts`) a measurement shows: `point` is
 * where MapKit says it draws the centre of the region it just reported
 * (`pointForCoordinate`), in a view of `size` with `inset` usable points covered at the
 * bottom. The two candidates are `inset / 2` points apart; null when the measurement cannot
 * tell (inset too small, the point is not on the vertical middle line — the map moved in the
 * meantime —, or it is near neither candidate).
 */
export function classifyMargins(
  point: { x?: unknown; y?: unknown } | null | undefined,
  size: Size | null | undefined,
  inset: number,
): MarginMode | null {
  if (!point || !size || !(inset >= MARGIN_PROBE_MIN_INSET)) return null;
  const { x, y } = point;
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x + y)) return null;
  if (Math.abs(x - size.width / 2) > 2) return null;
  const tolerance = inset / 8;
  const inner = Math.abs(y - nativeCentreY(size, inset, 'inner'));
  const whole = Math.abs(y - nativeCentreY(size, inset, 'whole'));
  if (inner <= tolerance && whole > tolerance) return 'inner';
  if (whole <= tolerance && inner > tolerance) return 'whole';
  return null;
}

/**
 * What MapKit does with a bottom margin, measured on the device and then kept: until then,
 * `DEFAULT_MARGIN_MODE`. The answer is decided after `MARGIN_PROBE_AGREEMENTS` measurements
 * in a row agree (one stray reading never decides), and never changes afterwards.
 */
export class MarginBehaviour {
  private decided: MarginMode | null = null;
  private candidate: MarginMode | null = null;
  private agreements = 0;

  /** The behaviour to convert with now. */
  get mode(): MarginMode {
    return this.decided ?? DEFAULT_MARGIN_MODE;
  }

  /** True once measured: no need to measure again. */
  get known(): boolean {
    return this.decided !== null;
  }

  /** A measurement (see `classifyMargins`). Returns true when it changed `mode`. */
  observe(point: { x?: unknown; y?: unknown } | null | undefined, size: Size, inset: number) {
    if (this.decided) return false;
    const seen = classifyMargins(point, size, inset);
    if (!seen) return false;
    if (seen === this.candidate) this.agreements += 1;
    else {
      this.candidate = seen;
      this.agreements = 1;
    }
    if (this.agreements < MARGIN_PROBE_AGREEMENTS) return false;
    const before = this.mode;
    this.decided = seen;
    return seen !== before;
  }
}

/** MapKit's behaviour is the same for every map in the app: measured once per session. */
export const appleMargins = new MarginBehaviour();

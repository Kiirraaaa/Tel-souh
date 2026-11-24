/**
 * Everything the map sheet decides that can be decided without a phone: its three heights,
 * where a drag ends, how far it may be pulled past its ends, and how the map and the floating
 * buttons react to it. Plain functions, unit-tested (`sheet-logic.test.ts`).
 *
 * The functions marked `'worklet'` also run on the UI thread, inside gesture callbacks and
 * animated styles: they must stay free of closures and of anything that is not plain maths.
 *
 * Heights are "visible heights": how many points of the screen the sheet covers, measured
 * from the bottom edge of the area the map tab draws in (on iPhone that area runs behind the
 * tab bar, so the bottom safe-area inset is part of every height).
 */

/** Visible heights of the three detents: collapsed, half, full. */
export type SheetHeights = readonly [number, number, number];

export type SheetIndex = 0 | 1 | 2;

export const COLLAPSED: SheetIndex = 0;
export const HALF: SheetIndex = 1;
export const FULL: SheetIndex = 2;

/** The grabber row at the top of the sheet. */
export const GRABBER_AREA = 22;
/** The search field: a 44 pt touch target. */
export const SEARCH_FIELD_HEIGHT = 44;
/** Space under the search field when the sheet is collapsed. */
export const COLLAPSED_GAP = 12;
/** Half height: this share of the window, but never less than `HALF_MIN`. */
export const HALF_SHARE = 0.45;
export const HALF_MIN = 300;
/** At full height the sheet stops this far under the top safe-area inset. */
export const FULL_TOP_GAP = 12;
/** Width from which the content moves into a floating side panel instead of a sheet. */
export const WIDE_MIN_WIDTH = 900;

/** Releasing faster than this (pt/s) counts as a fling: the sheet gets a little bounce. */
export const FLING_VELOCITY = 500;

/**
 * The three detents for a screen of `screenHeight` points (the map tab's own height).
 * Collapsed shows the grabber and the search field above the bottom inset; half is about 45 %
 * of the screen; full stops just under the status bar. They always increase strictly, even on
 * a very short window.
 */
export function sheetHeights({
  screenHeight,
  topInset,
  bottomInset,
}: {
  screenHeight: number;
  topInset: number;
  bottomInset: number;
}): SheetHeights {
  const safeTop = Math.max(0, topInset);
  const safeBottom = Math.max(0, bottomInset);
  const collapsed = Math.round(GRABBER_AREA + SEARCH_FIELD_HEIGHT + COLLAPSED_GAP + safeBottom);
  const full = Math.max(collapsed + 2, Math.round(screenHeight - safeTop - FULL_TOP_GAP));
  const wantedHalf = Math.round(Math.max(HALF_MIN, screenHeight * HALF_SHARE));
  const half = Math.min(full - 1, Math.max(collapsed + 1, wantedHalf));
  return [collapsed, half, full];
}

/** True when the screen is wide enough for the side panel (desktop browsers). */
export function isWideLayout(width: number): boolean {
  return width >= WIDE_MIN_WIDTH;
}

/**
 * How far a release at `velocity` (pt/s, positive downwards) would carry the sheet if it kept
 * sliding like a scroll view does (UIScrollView's normal deceleration rate, 0.998 per ms).
 * Positive: the sheet would end lower.
 */
export function projectedDistance(velocity: number): number {
  'worklet';
  const rate = 0.998;
  return ((velocity / 1000) * rate) / (1 - rate);
}

/** The detent whose height is nearest to `height`. */
export function nearestIndex(heights: SheetHeights, height: number): SheetIndex {
  'worklet';
  let best = 0;
  for (let i = 1; i < 3; i++) {
    if (Math.abs(heights[i] - height) < Math.abs(heights[best] - height)) best = i;
  }
  return best as SheetIndex;
}

/**
 * Where a drag ends: the detent nearest to where the sheet would come to rest if the release
 * velocity carried it on (`velocity` in pt/s, positive downwards). A gentle release settles on
 * the nearest detent; a flick goes on to the next one, or further.
 */
export function snapIndex(heights: SheetHeights, height: number, velocity: number): SheetIndex {
  'worklet';
  return nearestIndex(heights, height - projectedDistance(velocity));
}

/** Which spring a detent change uses: a little bounce only when the finger threw it. */
export function springNameFor(velocity: number): 'sheet' | 'sheetFling' {
  'worklet';
  return Math.abs(velocity) > FLING_VELOCITY ? 'sheetFling' : 'sheet';
}

/**
 * The height shown while a finger drags the sheet to `raw`: one for one between the collapsed
 * and full detents, then with growing resistance past them (`d·0.55·L / (L + 0.55·|d|)`,
 * L = 120 pt), so the sheet softly says there is nothing further.
 */
export function rubberBand(raw: number, min: number, max: number): number {
  'worklet';
  const limit = 120;
  const k = 0.55;
  if (raw > max) {
    const d = raw - max;
    return max + (d * k * limit) / (limit + k * d);
  }
  if (raw < min) {
    const d = min - raw;
    return min - (d * k * limit) / (limit + k * d);
  }
  return raw;
}

/** Tapping the grabber: collapsed → half → full → collapsed. */
export function nextIndex(index: SheetIndex): SheetIndex {
  return index === FULL ? COLLAPSED : ((index + 1) as SheetIndex);
}

/** Screen-reader "increment" / "decrement" on the grabber, which never wraps around. */
export function adjustIndex(index: SheetIndex, action: 'increment' | 'decrement'): SheetIndex {
  const next = index + (action === 'increment' ? 1 : -1);
  return Math.max(COLLAPSED, Math.min(FULL, next)) as SheetIndex;
}

/**
 * How much of the map the sheet covers, for the map's `bottomInset`: the settled detent,
 * collapsed or half. At full height the map is hidden anyway, so the half value is kept
 * (the map does not jump around behind the sheet).
 */
export function mapInsetFor(heights: SheetHeights, index: SheetIndex): number {
  return index === COLLAPSED ? heights[COLLAPSED] : heights[HALF];
}

/** Opacity of the shade over the map: none up to half height, slightly dimmed at full. */
export const MAX_DIM = 0.18;
export function dimOpacity(height: number, heights: SheetHeights): number {
  'worklet';
  const [, half, full] = heights;
  if (full <= half) return 0;
  const t = (height - half) / (full - half);
  return MAX_DIM * Math.max(0, Math.min(1, t));
}

/**
 * The floating buttons (top trailing) move up only if the sheet would otherwise cover them,
 * and only as far as the half detent takes it: `controlsBottom` is where the buttons end
 * (from the top of the screen), `gap` the room they keep above the sheet. Never moves them
 * down, and never past the top of the screen (`maxLift`).
 */
export function controlsOffset(
  height: number,
  heights: SheetHeights,
  screenHeight: number,
  controlsBottom: number,
  gap: number,
  maxLift: number,
): number {
  'worklet';
  const sheetTop = screenHeight - Math.min(height, heights[HALF]);
  const overlap = controlsBottom + gap - sheetTop;
  if (overlap <= 0) return 0;
  return -Math.min(overlap, Math.max(0, maxLift));
}

/**
 * Visibility of the floating buttons: fully there up to half height, gone well before full
 * (Apple removes them so that glass never sits on glass). Returns 0..1.
 */
export function controlsVisibility(height: number, heights: SheetHeights): number {
  'worklet';
  const [, half, full] = heights;
  const end = half + (full - half) * 0.6;
  if (end <= half) return height > half ? 0 : 1;
  const t = (height - half) / (end - half);
  return 1 - Math.max(0, Math.min(1, t));
}

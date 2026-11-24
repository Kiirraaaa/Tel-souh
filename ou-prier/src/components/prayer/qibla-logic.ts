import { angleDelta } from '@/lib/geo';

/**
 * Pure decisions behind the qibla dial: they cannot be tried without a phone in hand, so they
 * are written here and unit-tested.
 */

/**
 * The next continuous angle for a compass that reports headings in [0, 360).
 *
 * The dial is animated towards an ever-growing (or shrinking) angle instead of the raw heading,
 * so that going from 359° to 1° is a 2° turn and not a 358° spin back. `previous` is the last
 * value this function returned (null before the first reading). A reading that is not a finite
 * number is ignored: the previous value is kept.
 */
export function unwrapAngle(previous: number | null, heading: number): number | null {
  if (!Number.isFinite(heading)) return previous;
  const normalized = ((heading % 360) + 360) % 360;
  if (previous == null || !Number.isFinite(previous)) return normalized;
  return previous + angleDelta(previous, normalized);
}

/** Within this many degrees of the qibla, the phone starts to count as facing it… */
export const FACING_ENTER_DEGREES = 3;
/** …and it stops only beyond this many, so the state cannot flicker at the edge. */
export const FACING_LEAVE_DEGREES = 8;

/**
 * Whether the phone faces the qibla after a new heading, given whether it did before
 * (hysteresis: enter within ±3°, leave beyond ±8°). An unusable heading leaves the state as it
 * was.
 */
export function nextFacing(wasFacing: boolean, heading: number, qibla: number): boolean {
  if (!Number.isFinite(heading) || !Number.isFinite(qibla)) return wasFacing;
  const off = Math.abs(angleDelta(heading, qibla));
  return wasFacing ? off <= FACING_LEAVE_DEGREES : off <= FACING_ENTER_DEGREES;
}

/* ------------------------------------ dial geometry ------------------------------------ */

export type Point = { x: number; y: number };

/**
 * A point of a dial centred on (`cx`, `cy`), `distance` from the centre, in the direction
 * `degrees` clockwise from the top (screen coordinates: y grows downwards).
 */
export function pointOnDial(cx: number, cy: number, distance: number, degrees: number): Point {
  const radians = (degrees * Math.PI) / 180;
  return { x: cx + distance * Math.sin(radians), y: cy - distance * Math.cos(radians) };
}

export type Tick = {
  degrees: number;
  /** Every 30°: longer and brighter. */
  major: boolean;
  /** The north tick, drawn in red. */
  north: boolean;
  from: Point;
  to: Point;
};

/**
 * The tick marks of a dial of radius `radius` (centred in a `2·radius` square): one every
 * `step` degrees, ending at the rim, `majorLength` long every `majorEvery` degrees and
 * `minorLength` otherwise.
 */
export function dialTicks({
  radius,
  step = 5,
  majorEvery = 30,
  minorLength,
  majorLength,
}: {
  radius: number;
  step?: number;
  majorEvery?: number;
  minorLength: number;
  majorLength: number;
}): Tick[] {
  const ticks: Tick[] = [];
  if (!(step > 0) || !(radius > 0)) return ticks;
  for (let degrees = 0; degrees < 360; degrees += step) {
    const major = degrees % majorEvery === 0;
    const length = major ? majorLength : minorLength;
    ticks.push({
      degrees,
      major,
      north: degrees === 0,
      from: pointOnDial(radius, radius, radius - length, degrees),
      to: pointOnDial(radius, radius, radius, degrees),
    });
  }
  return ticks;
}

import {
  FACING_ENTER_DEGREES,
  FACING_LEAVE_DEGREES,
  dialTicks,
  nextFacing,
  pointOnDial,
  unwrapAngle,
} from './qibla-logic';

/** Feeds a sequence of headings, as the compass would, and returns every unwrapped value. */
const unwrapAll = (headings: number[], start: number | null = null) => {
  const values: (number | null)[] = [];
  let previous = start;
  for (const heading of headings) {
    previous = unwrapAngle(previous, heading);
    values.push(previous);
  }
  return values;
};

describe('unwrapAngle', () => {
  it('starts from the first reading, normalized to [0, 360)', () => {
    expect(unwrapAngle(null, 12)).toBe(12);
    expect(unwrapAngle(null, 372)).toBe(12);
    expect(unwrapAngle(null, -10)).toBe(350);
  });

  it('crosses north clockwise by the short way: 359° → 1° turns 2°', () => {
    expect(unwrapAll([350, 359, 1, 10])).toEqual([350, 359, 361, 370]);
  });

  it('crosses north anticlockwise by the short way: 1° → 359° turns −2°', () => {
    expect(unwrapAll([10, 1, 359, 340])).toEqual([10, 1, -1, -20]);
  });

  it('keeps counting over several turns in both directions', () => {
    const clockwise = [0, 90, 180, 270, 0, 90, 180, 270, 0];
    expect(unwrapAll(clockwise)).toEqual([0, 90, 180, 270, 360, 450, 540, 630, 720]);
    const anticlockwise = [0, 270, 180, 90, 0, 270, 180];
    expect(unwrapAll(anticlockwise)).toEqual([0, -90, -180, -270, -360, -450, -540]);
  });

  it('never turns more than half a turn for one reading', () => {
    let previous: number | null = null;
    for (const heading of [5, 200, 15, 300, 100, 359, 0.5, 180, 181, 179]) {
      const next = unwrapAngle(previous, heading);
      if (previous != null && next != null)
        expect(Math.abs(next - previous)).toBeLessThanOrEqual(180);
      // The unwrapped value always points the same way as the reading.
      expect((((next as number) % 360) + 360) % 360).toBeCloseTo(heading, 9);
      previous = next;
    }
  });

  it('ignores readings that are not numbers', () => {
    expect(unwrapAll([350, Number.NaN, 5, Number.POSITIVE_INFINITY, 10])).toEqual([
      350, 350, 365, 365, 370,
    ]);
    expect(unwrapAngle(null, Number.NaN)).toBeNull();
  });

  it('continues from an earlier value that is far from [0, 360)', () => {
    expect(unwrapAngle(725, 3)).toBe(723);
    expect(unwrapAngle(-358, 359)).toBe(-361);
  });
});

describe('nextFacing', () => {
  const qibla = 59;

  it('enters within ±3° and not before', () => {
    expect(FACING_ENTER_DEGREES).toBe(3);
    expect(nextFacing(false, 55, qibla)).toBe(false);
    expect(nextFacing(false, 56, qibla)).toBe(true);
    expect(nextFacing(false, 62, qibla)).toBe(true);
    expect(nextFacing(false, 62.5, qibla)).toBe(false);
  });

  it('leaves only beyond ±8° (hysteresis)', () => {
    expect(FACING_LEAVE_DEGREES).toBe(8);
    expect(nextFacing(true, 66, qibla)).toBe(true);
    expect(nextFacing(true, 51, qibla)).toBe(true);
    expect(nextFacing(true, 67.5, qibla)).toBe(false);
    expect(nextFacing(true, 50, qibla)).toBe(false);
  });

  it('does not flicker while the heading wobbles around the edge', () => {
    let facing = false;
    const states: boolean[] = [];
    for (const heading of [50, 54, 57, 61, 64, 62, 66, 63, 65, 68, 64, 61]) {
      facing = nextFacing(facing, heading, qibla);
      states.push(facing);
    }
    expect(states).toEqual([
      false,
      false,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      false,
      false,
      true,
    ]);
  });

  it('works across north', () => {
    expect(nextFacing(false, 358, 1)).toBe(true);
    expect(nextFacing(true, 354, 1)).toBe(true);
    expect(nextFacing(true, 352, 1)).toBe(false);
  });

  it('keeps the state for an unusable heading', () => {
    expect(nextFacing(true, Number.NaN, qibla)).toBe(true);
    expect(nextFacing(false, Number.NaN, qibla)).toBe(false);
  });
});

describe('dial geometry', () => {
  it('places 0° at the top and turns clockwise', () => {
    const top = pointOnDial(100, 100, 50, 0);
    expect(top.x).toBeCloseTo(100, 9);
    expect(top.y).toBeCloseTo(50, 9);
    const right = pointOnDial(100, 100, 50, 90);
    expect(right.x).toBeCloseTo(150, 9);
    expect(right.y).toBeCloseTo(100, 9);
    const bottom = pointOnDial(100, 100, 50, 180);
    expect(bottom.y).toBeCloseTo(150, 9);
  });

  it('draws a tick every 5°, longer every 30°, north marked', () => {
    const ticks = dialTicks({ radius: 120, minorLength: 6, majorLength: 14 });
    expect(ticks).toHaveLength(72);
    expect(ticks.filter((tick) => tick.major).map((tick) => tick.degrees)).toEqual([
      0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330,
    ]);
    expect(ticks.filter((tick) => tick.north).map((tick) => tick.degrees)).toEqual([0]);
    const length = (t: (typeof ticks)[number]) => Math.hypot(t.to.x - t.from.x, t.to.y - t.from.y);
    expect(length(ticks[0])).toBeCloseTo(14, 9);
    expect(length(ticks[1])).toBeCloseTo(6, 9);
    // Every tick ends on the rim.
    for (const tick of ticks)
      expect(Math.hypot(tick.to.x - 120, tick.to.y - 120)).toBeCloseTo(120, 9);
  });

  it('draws nothing for a degenerate dial', () => {
    expect(dialTicks({ radius: 0, minorLength: 6, majorLength: 14 })).toEqual([]);
    expect(dialTicks({ radius: 100, step: 0, minorLength: 6, majorLength: 14 })).toEqual([]);
  });
});

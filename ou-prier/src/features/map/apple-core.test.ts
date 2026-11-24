import {
  MAP_TAP_AFTER_MARKER_MS,
  MARGIN_PROBE_MIN_INSET,
  MarginBehaviour,
  MoveTracker,
  PressFilter,
  ReadyQueue,
  RegionGate,
  classifyMargins,
  planSelection,
  prepareMarkers,
} from './apple-core';

describe('ReadyQueue', () => {
  it('holds commands until ready, runs them in order, then runs new ones at once', () => {
    const ran: string[] = [];
    const queue = new ReadyQueue<string>((item) => ran.push(item));
    queue.dispatch('a');
    queue.dispatch('b');
    expect(ran).toEqual([]);
    expect(queue.waiting).toEqual(['a', 'b']);
    queue.markReady();
    expect(ran).toEqual(['a', 'b']);
    expect(queue.waiting).toEqual([]);
    queue.dispatch('c');
    expect(ran).toEqual(['a', 'b', 'c']);
    queue.markReady();
    expect(ran).toEqual(['a', 'b', 'c']);
  });

  it('keeps only the latest commands when many arrive before ready', () => {
    const ran: number[] = [];
    const queue = new ReadyQueue<number>((item) => ran.push(item), 3);
    for (let i = 1; i <= 6; i++) queue.dispatch(i);
    queue.markReady();
    expect(ran).toEqual([4, 5, 6]);
  });

  it('uses the latest runner', () => {
    const first: number[] = [];
    const second: number[] = [];
    const queue = new ReadyQueue<number>((item) => first.push(item));
    queue.dispatch(1);
    queue.setRunner((item) => second.push(item));
    queue.markReady();
    expect(first).toEqual([]);
    expect(second).toEqual([1]);
  });
});

describe('PressFilter', () => {
  it('forwards a marker tap once, even when it arrives twice', () => {
    const filter = new PressFilter();
    expect(filter.marker('a', 1000)).toBe(true);
    expect(filter.marker('a', 1100)).toBe(false);
    expect(filter.marker('b', 1150)).toBe(true);
    expect(filter.marker('b', 2000)).toBe(true);
  });

  it('does not let a marker tap also count as a tap on the map', () => {
    const filter = new PressFilter();
    // The bubbling marker event that reaches the map's onPress.
    expect(filter.map(10, { action: 'marker-press', id: 'a' })).toBe(false);
    expect(filter.map(10, { id: 'a' })).toBe(false);
    filter.marker('a', 1000);
    // The map's own tap recogniser, which fires after the double-tap delay.
    expect(filter.map(1300, { action: 'press' })).toBe(false);
    expect(filter.map(1000 + MAP_TAP_AFTER_MARKER_MS, { action: 'press' })).toBe(true);
  });

  it('forwards ordinary taps on the map', () => {
    const filter = new PressFilter();
    expect(filter.map(5, { action: 'press' })).toBe(true);
    expect(filter.map(6, null)).toBe(true);
    expect(filter.map(7)).toBe(true);
  });
});

describe('planSelection', () => {
  const m1 = { name: 'marker 1' };
  const m1again = { name: 'marker 1, remounted' };
  const m2 = { name: 'marker 2' };

  it('selects the app’s choice when it changes, and deselects the previous one', () => {
    expect(planSelection({ id: null, instance: null }, { id: 'a', instance: m1 }, null)).toEqual({
      deselect: [],
      select: 'a',
    });
    expect(planSelection({ id: 'a', instance: m1 }, { id: 'b', instance: m2 }, null)).toEqual({
      deselect: ['a'],
      select: 'b',
    });
    expect(planSelection({ id: 'b', instance: m2 }, { id: null, instance: null }, null)).toEqual({
      deselect: ['b'],
      select: null,
    });
  });

  it('does nothing when nothing changed (no repeated selection on every render)', () => {
    expect(planSelection({ id: 'a', instance: m1 }, { id: 'a', instance: m1 }, null)).toEqual({
      deselect: [],
      select: null,
    });
    expect(planSelection({ id: null, instance: null }, { id: null, instance: null }, null)).toEqual(
      {
        deselect: [],
        select: null,
      },
    );
  });

  it('selects again when the selected marker was remounted', () => {
    expect(planSelection({ id: 'a', instance: m1 }, { id: 'a', instance: m1again }, null)).toEqual({
      deselect: [],
      select: 'a',
    });
  });

  it('waits for a selected marker that is not on the map yet', () => {
    expect(planSelection({ id: null, instance: null }, { id: 'a', instance: null }, null)).toEqual({
      deselect: [],
      select: null,
    });
    expect(planSelection({ id: 'a', instance: null }, { id: 'a', instance: m1 }, null)).toEqual({
      deselect: [],
      select: 'a',
    });
  });

  it('undoes MapKit’s own selection of a tapped marker the app did not choose', () => {
    expect(planSelection({ id: null, instance: null }, { id: null, instance: null }, 'a')).toEqual({
      deselect: ['a'],
      select: null,
    });
    expect(planSelection({ id: 'b', instance: m2 }, { id: 'b', instance: m2 }, 'a')).toEqual({
      deselect: ['a'],
      select: 'b',
    });
    // The tap was accepted: the tapped marker is the new selection.
    expect(planSelection({ id: 'b', instance: m2 }, { id: 'a', instance: m1 }, 'a')).toEqual({
      deselect: ['b'],
      select: 'a',
    });
  });
});

describe('MoveTracker', () => {
  it('lifts on every move and settles with a haptic only after a gesture', () => {
    const tracker = new MoveTracker();
    expect(tracker.start(1000, true)).toBe(true);
    expect(tracker.complete()).toEqual({ settle: true, haptic: true });

    tracker.programmatic(2000);
    expect(tracker.start(2050, true)).toBe(true);
    expect(tracker.complete()).toEqual({ settle: true, haptic: false });

    // Another programmatic move before the first one ends: still silent.
    tracker.programmatic(3000);
    tracker.start(3010, true);
    tracker.programmatic(3020);
    expect(tracker.complete()).toEqual({ settle: true, haptic: false });
  });

  it('ignores moves before the map is ready (the initial region) and lone completions', () => {
    const tracker = new MoveTracker();
    tracker.start(10, false);
    expect(tracker.complete()).toEqual({ settle: true, haptic: false });
    expect(tracker.complete()).toEqual({ settle: false, haptic: false });
  });

  it('forgets a programmatic move that never started', () => {
    const tracker = new MoveTracker();
    tracker.programmatic(0);
    tracker.start(5000, true);
    expect(tracker.complete()).toEqual({ settle: true, haptic: true });
  });
});

describe('RegionGate', () => {
  it('holds regions until open, then sends the latest one (or the fallback), then passes them', () => {
    const gate = new RegionGate<string>();
    expect(gate.offer('r1')).toBeNull();
    expect(gate.offer('r2')).toBeNull();
    expect(gate.open('fallback')).toBe('r2');
    expect(gate.offer('r3')).toBe('r3');
  });

  it('uses the computed region when MapKit reported none before ready', () => {
    const gate = new RegionGate<string>();
    expect(gate.open('fallback')).toBe('fallback');
    expect(new RegionGate<string>().open(null)).toBeNull();
  });
});

describe('prepareMarkers', () => {
  const at = (id: string, lat: number, lng: number) => ({ id, lat, lng, kind: 'mosque' as const });

  it('drops invalid coordinates and repeated ids, keeping the order', () => {
    const list = [
      at('a', 45, -73),
      at('b', Number.NaN, 2),
      at('a', 1, 1),
      at('c', 95, 0),
      at('d', 10, 200),
      at('e', -10, 179),
    ];
    expect(prepareMarkers(list, { center: null, selectedId: null }).map((m) => m.id)).toEqual([
      'a',
      'e',
    ]);
  });

  it('returns everything when under the limit', () => {
    const list = [at('a', 1, 1), at('b', 2, 2)];
    expect(prepareMarkers(list, { center: { lat: 0, lng: 0 }, selectedId: null, max: 5 })).toEqual(
      list,
    );
  });

  it('keeps the nearest markers to the centre past the limit, and always the selected one', () => {
    const list = [at('far', 10, 10), at('near', 0.1, 0.1), at('mid', 1, 1), at('selected', 20, 20)];
    const center = { lat: 0, lng: 0 };
    expect(prepareMarkers(list, { center, selectedId: null, max: 2 }).map((m) => m.id)).toEqual([
      'near',
      'mid',
    ]);
    expect(
      prepareMarkers(list, { center, selectedId: 'selected', max: 2 }).map((m) => m.id),
    ).toEqual(['near', 'selected']);
  });

  it('measures distance across the antimeridian', () => {
    const list = [at('east', 0, 179.5), at('west', 0, -100)];
    expect(
      prepareMarkers(list, { center: { lat: 0, lng: -179.5 }, selectedId: null, max: 1 }).map(
        (m) => m.id,
      ),
    ).toEqual(['east']);
  });
});

describe('classifyMargins', () => {
  const size = { width: 390, height: 844 };
  const inset = 358;

  it("tells where MapKit draws the region's centre: middle of the uncovered part, or of the view", () => {
    expect(classifyMargins({ x: 195, y: (844 - 358) / 2 + 3 }, size, inset)).toBe('inner');
    expect(classifyMargins({ x: 195.5, y: 844 / 2 - 2 }, size, inset)).toBe('whole');
  });

  it('cannot tell from a small inset, a moved map, a point near neither, or nonsense', () => {
    const small = MARGIN_PROBE_MIN_INSET - 1;
    expect(classifyMargins({ x: 195, y: (844 - small) / 2 }, size, small)).toBeNull();
    expect(classifyMargins({ x: 230, y: 243 }, size, inset)).toBeNull();
    expect(classifyMargins({ x: 195, y: 332 }, size, inset)).toBeNull();
    expect(classifyMargins({ x: '195', y: 243 }, size, inset)).toBeNull();
    expect(classifyMargins({ x: Number.NaN, y: 243 }, size, inset)).toBeNull();
    expect(classifyMargins(null, size, inset)).toBeNull();
    expect(classifyMargins({ x: 195, y: 243 }, null, inset)).toBeNull();
  });
});

describe('MarginBehaviour', () => {
  const size = { width: 390, height: 844 };
  const inner = { x: 195, y: 243 };
  const whole = { x: 195, y: 422 };

  it('assumes the uncovered part until measured', () => {
    const margins = new MarginBehaviour();
    expect(margins.mode).toBe('inner');
    expect(margins.known).toBe(false);
  });

  it('decides after two agreeing measurements, says when the mode changed, then keeps it', () => {
    const margins = new MarginBehaviour();
    expect(margins.observe(whole, size, 358)).toBe(false);
    expect(margins.mode).toBe('inner');
    expect(margins.observe(whole, size, 358)).toBe(true);
    expect(margins.mode).toBe('whole');
    expect(margins.known).toBe(true);
    expect(margins.observe(inner, size, 358)).toBe(false);
    expect(margins.observe(inner, size, 358)).toBe(false);
    expect(margins.mode).toBe('whole');
  });

  it('confirming the assumption changes nothing; a stray reading starts the count again', () => {
    const margins = new MarginBehaviour();
    expect(margins.observe(whole, size, 358)).toBe(false);
    expect(margins.observe(inner, size, 358)).toBe(false);
    expect(margins.known).toBe(false);
    expect(margins.observe({ x: 300, y: 422 }, size, 358)).toBe(false);
    expect(margins.observe(inner, size, 358)).toBe(false);
    expect(margins.known).toBe(true);
    expect(margins.mode).toBe('inner');
  });
});

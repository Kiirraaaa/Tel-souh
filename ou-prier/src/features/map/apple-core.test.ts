import {
  APPLE_POI_CATEGORIES,
  CentreTracker,
  MAP_TAP_AFTER_MARKER_MS,
  MoveTracker,
  PressFilter,
  ReadyQueue,
  RegionGate,
  planSelection,
  prepareMarkers,
} from './apple-core';
import { mapKitPadding, modelFrame } from './region';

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

describe('CentreTracker', () => {
  const size = { width: 430, height: 932 };
  const bars = { top: 59, bottom: 83 };
  const covered = 419;
  const padding = mapKitPadding(covered, bars, size.height);
  const model = modelFrame(size, covered, bars).centreY;
  const at = (y: number) => ({ x: 215, y });

  it('uses the model until two readings agree', () => {
    const tracker = new CentreTracker();
    expect(tracker.centreY(size, bars, padding, covered)).toBe(model);
    expect(tracker.known(size, bars, padding)).toBe(false);
    expect(tracker.observe(at(model + 30), size, bars, padding, covered)).toBe(false);
    expect(tracker.centreY(size, bars, padding, covered)).toBe(model);
    expect(tracker.observe(at(model + 31), size, bars, padding, covered)).toBe(true);
    expect(tracker.centreY(size, bars, padding, covered)).toBeCloseTo(model + 30.5, 9);
    expect(tracker.known(size, bars, padding)).toBe(true);
  });

  it('says nothing changed when the measurement confirms the model (no visible jump)', () => {
    const tracker = new CentreTracker();
    tracker.observe(at(model + 0.2), size, bars, padding, covered);
    expect(tracker.observe(at(model - 0.1), size, bars, padding, covered)).toBe(false);
    expect(tracker.known(size, bars, padding)).toBe(true);
    expect(Math.abs(tracker.centreY(size, bars, padding, covered) - model)).toBeLessThan(0.5);
  });

  it('a stray reading starts the count again; readings off the middle line or outside are ignored', () => {
    const tracker = new CentreTracker();
    tracker.observe(at(model + 30), size, bars, padding, covered);
    tracker.observe(at(model - 40), size, bars, padding, covered);
    expect(tracker.known(size, bars, padding)).toBe(false);
    expect(tracker.observe({ x: 300, y: model - 40 }, size, bars, padding, covered)).toBe(false);
    expect(tracker.observe({ x: '215', y: model }, size, bars, padding, covered)).toBe(false);
    expect(tracker.observe(at(Number.NaN), size, bars, padding, covered)).toBe(false);
    expect(tracker.observe(at(-5), size, bars, padding, covered)).toBe(false);
    expect(tracker.observe(null, size, bars, padding, covered)).toBe(false);
    expect(tracker.known(size, bars, padding)).toBe(false);
    expect(tracker.observe(at(model - 41), size, bars, padding, covered)).toBe(true);
  });

  it('predicts another padding from what was measured (k), then prefers a measurement of it', () => {
    const tracker = new CentreTracker();
    // MapKit's real bars: 10 points more at the top than the model says.
    tracker.observe(at(model + 5), size, bars, padding, covered);
    tracker.observe(at(model + 5), size, bars, padding, covered);
    const otherCovered = 120;
    const otherPadding = mapKitPadding(otherCovered, bars, size.height);
    const otherModel = modelFrame(size, otherCovered, bars).centreY;
    expect(tracker.centreY(size, bars, otherPadding, otherCovered)).toBeCloseTo(otherModel + 5, 9);
    expect(tracker.known(size, bars, otherPadding)).toBe(false);
    tracker.observe(at(otherModel + 7), size, bars, otherPadding, otherCovered);
    tracker.observe(at(otherModel + 7), size, bars, otherPadding, otherCovered);
    expect(tracker.centreY(size, bars, otherPadding, otherCovered)).toBeCloseTo(otherModel + 7, 9);
    // The first padding keeps its own measurement.
    expect(tracker.centreY(size, bars, padding, covered)).toBeCloseTo(model + 5, 9);
  });

  it('a reading must agree with one taken under the same padding', () => {
    const tracker = new CentreTracker();
    tracker.observe(at(400), size, bars, padding, covered);
    expect(tracker.observe(at(400), size, bars, padding + 50, covered)).toBe(false);
    expect(tracker.known(size, bars, padding)).toBe(false);
  });

  it('forgets everything when the size or the bars change', () => {
    const tracker = new CentreTracker();
    tracker.observe(at(model + 20), size, bars, padding, covered);
    tracker.observe(at(model + 20), size, bars, padding, covered);
    expect(tracker.known(size, bars, padding)).toBe(true);
    const otherBars = { top: 59, bottom: 90 };
    expect(tracker.known(size, otherBars, padding)).toBe(false);
    expect(tracker.centreY(size, otherBars, padding, covered)).toBe(
      modelFrame(size, covered, otherBars).centreY,
    );
    const rotated = { width: 932, height: 430 };
    expect(tracker.known(rotated, otherBars, 0)).toBe(false);
  });
});

describe('APPLE_POI_CATEGORIES', () => {
  it('uses only category strings that the native code of react-native-maps knows', () => {
    // Node's file system, typed by hand (no Node typings in the project). Jest runs from the root.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { readFileSync } = require('fs') as {
      readFileSync(path: string, encoding: 'utf8'): string;
    };
    const native = readFileSync(
      `${process.cwd()}/node_modules/react-native-maps/ios/AirMaps/AIRMap.mm`,
      'utf8',
    );
    const known = new Set(
      Array.from(native.matchAll(/map\[@"(\w+)"\] = MKPointOfInterestCategory/g), (m) => m[1]),
    );
    expect(known.size).toBeGreaterThan(40);
    for (const category of APPLE_POI_CATEGORIES) expect(known.has(category)).toBe(true);
    // None of them is an iOS 18-only category (those are skipped on older systems).
    const ios18 = native.slice(native.indexOf('Categories available since iOS 18.0'));
    for (const category of APPLE_POI_CATEGORIES)
      expect(ios18.includes(`@"${category}"`)).toBe(false);
  });
});

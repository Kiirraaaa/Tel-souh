import { MapBridge, normalizeInset, type BridgeCallbacks, type BridgeState } from './bridge-core';
import type { MapColors, MapCommand, MapMarker, MapRegion } from './types';

const COLORS: MapColors = {
  mosque: '#0E6B5C',
  prayerRoom: '#1D6FA5',
  community: '#B45309',
  mine: '#7C3AED',
  user: '#2563EB',
  selection: '#14231F',
  background: '#F6F5F0',
};

const MARKERS: MapMarker[] = [
  { id: 'osm:node/1', lat: 45.5032, lng: -73.5702, kind: 'mosque', label: 'Mosquée du Centre' },
];

const state = (overrides: Partial<BridgeState> = {}): BridgeState => ({
  markers: MARKERS,
  selectedId: null,
  userLocation: null,
  pickMode: false,
  interactive: true,
  colorScheme: 'light',
  colors: COLORS,
  ...overrides,
});

const region = (lat: number, lng: number, zoom: number): MapRegion => ({
  center: { lat, lng },
  zoom,
  bounds: { south: lat - 0.01, north: lat + 0.01, west: lng - 0.01, east: lng + 0.01 },
});

/** A bridge wired to a recording "page". */
function setup(initial: BridgeState = state(), callbacks: BridgeCallbacks = {}) {
  const sent: MapCommand[] = [];
  const send = (command: MapCommand) => void sent.push(command);
  const bridge = new MapBridge(initial, send);
  bridge.sync(initial, callbacks, send);
  const types = () => sent.map((command) => command.type);
  return { bridge, sent, send, types };
}

describe('MapBridge', () => {
  it('sends nothing until the page says it is ready', () => {
    const { bridge, sent, send } = setup();
    bridge.sync(state({ selectedId: 'osm:node/1' }), {}, send);
    bridge.dispatch({ type: 'flyTo', center: { lat: 45.5, lng: -73.6 } });
    expect(sent).toEqual([]);
  });

  it('replays the whole current state when the page is ready, then the queued moves', () => {
    const onReady = jest.fn();
    const { bridge, sent, send, types } = setup();
    // The props changed while the page was loading: the latest ones are what must be sent.
    const latest = state({
      selectedId: 'osm:node/1',
      userLocation: { lat: 45.5, lng: -73.57, accuracy: 20 },
      pickMode: true,
      interactive: false,
      colorScheme: 'dark',
    });
    bridge.sync(latest, { onReady }, send);
    bridge.dispatch({ type: 'flyTo', center: { lat: 45.6, lng: -73.6 }, zoom: 15 });
    bridge.dispatch({
      type: 'fitBounds',
      bounds: { south: 45, north: 46, west: -74, east: -73 },
    });

    bridge.handleMessage(JSON.stringify({ type: 'ready' }));

    expect(types()).toEqual([
      'setTheme',
      'setInteractive',
      'setPickMode',
      'setMarkers',
      'setSelected',
      'setUserLocation',
      'flyTo',
      'fitBounds',
    ]);
    expect(sent).toContainEqual({ type: 'setTheme', colorScheme: 'dark', colors: COLORS });
    expect(sent).toContainEqual({ type: 'setInteractive', enabled: false });
    expect(sent).toContainEqual({ type: 'setPickMode', enabled: true });
    expect(sent).toContainEqual({ type: 'setMarkers', markers: MARKERS });
    expect(sent).toContainEqual({ type: 'setSelected', id: 'osm:node/1' });
    expect(sent).toContainEqual({
      type: 'setUserLocation',
      location: { lat: 45.5, lng: -73.57, accuracy: 20 },
    });
    expect(onReady).toHaveBeenCalledTimes(1);

    // The queue is emptied: a second "ready" does not replay old moves.
    sent.length = 0;
    bridge.handleMessage({ type: 'ready' });
    expect(types()).not.toContain('flyTo');
    expect(types()).not.toContain('fitBounds');
  });

  it('afterwards sends only what changed', () => {
    const initial = state();
    const { bridge, sent, send, types } = setup(initial);
    bridge.handleMessage({ type: 'ready' });
    sent.length = 0;

    // Same values, same references: nothing to say.
    bridge.sync({ ...initial }, {}, send);
    expect(sent).toEqual([]);

    const selected = { ...initial, selectedId: 'osm:node/1' };
    bridge.sync(selected, {}, send);
    expect(sent).toEqual([{ type: 'setSelected', id: 'osm:node/1' }]);

    sent.length = 0;
    const moved = { ...selected, userLocation: { lat: 45.5, lng: -73.57 } };
    bridge.sync(moved, {}, send);
    expect(sent).toEqual([{ type: 'setUserLocation', location: { lat: 45.5, lng: -73.57 } }]);

    sent.length = 0;
    const newMarkers: MapMarker[] = [];
    bridge.sync(
      { ...moved, markers: newMarkers, pickMode: true, interactive: false, colorScheme: 'dark' },
      {},
      send,
    );
    expect(types()).toEqual(['setTheme', 'setInteractive', 'setPickMode', 'setMarkers']);

    // Once ready, moves go straight through.
    sent.length = 0;
    bridge.dispatch({ type: 'flyTo', center: { lat: 1, lng: 2 } });
    expect(sent).toEqual([{ type: 'flyTo', center: { lat: 1, lng: 2 } }]);
  });

  it('passes what happens on the map to the latest callbacks', () => {
    const first = { onMarkerPress: jest.fn() };
    const latest = {
      onRegionChange: jest.fn(),
      onMarkerPress: jest.fn(),
      onMapPress: jest.fn(),
      onLongPress: jest.fn(),
      onTileError: jest.fn(),
    };
    const { bridge, send } = setup(state(), first);
    bridge.sync(state(), latest, send);
    bridge.handleMessage({ type: 'ready' });

    const where = region(45.5, -73.57, 14);
    bridge.handleMessage({ type: 'regionChange', region: where });
    bridge.handleMessage({ type: 'markerPress', id: 'osm:node/1' });
    bridge.handleMessage({ type: 'mapPress', position: { lat: 45.5, lng: -73.5 } });
    bridge.handleMessage({ type: 'longPress', position: { lat: 45.6, lng: -73.6 } });

    expect(latest.onRegionChange).toHaveBeenCalledWith(where);
    expect(latest.onMarkerPress).toHaveBeenCalledWith('osm:node/1');
    expect(latest.onMapPress).toHaveBeenCalledWith({ lat: 45.5, lng: -73.5 });
    expect(latest.onLongPress).toHaveBeenCalledWith({ lat: 45.6, lng: -73.6 });
    expect(first.onMarkerPress).not.toHaveBeenCalled();

    // Only a failure of the base map is reported as such; a script error is not.
    bridge.handleMessage({ type: 'error', message: 'boom' });
    expect(latest.onTileError).not.toHaveBeenCalled();
    bridge.handleMessage({ type: 'error', message: 'tiles' });
    expect(latest.onTileError).toHaveBeenCalledTimes(1);
  });

  it('passes on how much of the map was covered when a view was drawn, if it makes sense', () => {
    const onRegionChange = jest.fn();
    const { bridge, send } = setup(state(), { onRegionChange });
    bridge.sync(state(), { onRegionChange }, send);
    bridge.handleMessage({ type: 'ready' });
    bridge.handleMessage({
      type: 'regionChange',
      region: { ...region(45.5, -73.57, 14), coveredBottom: 358 },
    });
    expect(onRegionChange).toHaveBeenLastCalledWith({
      ...region(45.5, -73.57, 14),
      coveredBottom: 358,
    });
    bridge.handleMessage({
      type: 'regionChange',
      region: { ...region(45.5, -73.57, 14), coveredBottom: -3 },
    });
    expect(onRegionChange.mock.calls.at(-1)[0]).not.toHaveProperty('coveredBottom');
    bridge.handleMessage({
      type: 'regionChange',
      region: { ...region(45.5, -73.57, 14), coveredBottom: 'x' },
    });
    expect(onRegionChange.mock.calls.at(-1)[0]).not.toHaveProperty('coveredBottom');
  });

  it('ignores messages it does not understand', () => {
    const callbacks = { onMarkerPress: jest.fn(), onMapPress: jest.fn(), onReady: jest.fn() };
    const { bridge, sent } = setup(state(), callbacks);
    for (const bad of [
      null,
      42,
      'not json',
      '{"type":"markerPress"}',
      { type: 'mapPress', position: { lat: 999, lng: 0 } },
      { type: 'launchMissiles' },
    ]) {
      expect(() => bridge.handleMessage(bad)).not.toThrow();
    }
    expect(callbacks.onMarkerPress).not.toHaveBeenCalled();
    expect(callbacks.onMapPress).not.toHaveBeenCalled();
    expect(callbacks.onReady).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  describe('when the page has to be started again', () => {
    it('waits for the new page, then restores the places and the view', () => {
      const onReady = jest.fn();
      const initial = state({ selectedId: 'osm:node/1' });
      const { bridge, sent, send, types } = setup(initial, { onReady });
      bridge.handleMessage({ type: 'ready' });
      bridge.handleMessage({ type: 'regionChange', region: region(45.5, -73.57, 14) });
      bridge.handleMessage({ type: 'regionChange', region: region(48.8566, 2.3522, 16.5) });
      sent.length = 0;

      bridge.markReloading();
      // Nothing can be delivered to a page that is gone; changes and moves wait.
      const changed = { ...initial, selectedId: null };
      bridge.sync(changed, { onReady }, send);
      bridge.dispatch({ type: 'flyTo', center: { lat: 1, lng: 2 } });
      expect(sent).toEqual([]);

      bridge.handleMessage({ type: 'ready' });
      expect(types()).toEqual([
        'setTheme',
        'setInteractive',
        'setPickMode',
        'setMarkers',
        'setSelected',
        'setUserLocation',
        'setView',
        'flyTo',
      ]);
      expect(sent).toContainEqual({ type: 'setSelected', id: null });
      // Back to the last place the user was looking at — not the first one.
      expect(sent).toContainEqual({
        type: 'setView',
        center: { lat: 48.8566, lng: 2.3522 },
        zoom: 16.5,
      });
      expect(onReady).toHaveBeenCalledTimes(2);

      // The view is restored once: a later restart of an untouched page restores it again
      // only because markReloading() was called again.
      sent.length = 0;
      bridge.handleMessage({ type: 'ready' });
      expect(types()).not.toContain('setView');
    });

    it('has no view to restore when the map never reported one', () => {
      const { bridge, types } = setup();
      bridge.markReloading();
      bridge.handleMessage({ type: 'ready' });
      expect(types()).not.toContain('setView');
    });

    it('keeps the view across two restarts in a row', () => {
      const { bridge, sent } = setup();
      bridge.handleMessage({ type: 'ready' });
      bridge.handleMessage({ type: 'regionChange', region: region(45.5, -73.57, 14) });
      bridge.markReloading();
      // The replacement page dies before it could start.
      bridge.markReloading();
      sent.length = 0;
      bridge.handleMessage({ type: 'ready' });
      expect(sent).toContainEqual({
        type: 'setView',
        center: { lat: 45.5, lng: -73.57 },
        zoom: 14,
      });
    });
  });
  describe('the part of the map covered by a sheet', () => {
    it('is sent only when it changes, as a whole number of points', () => {
      const initial = state({ bottomInset: 78 });
      const { bridge, sent, send } = setup(initial);
      bridge.handleMessage({ type: 'ready' });
      expect(sent).toContainEqual({ type: 'setBottomInset', px: 78 });

      sent.length = 0;
      bridge.sync({ ...initial }, {}, send);
      bridge.sync({ ...initial, bottomInset: 78.2 }, {}, send);
      expect(sent).toEqual([]);

      bridge.sync({ ...initial, bottomInset: 357.6 }, {}, send);
      expect(sent).toEqual([{ type: 'setBottomInset', px: 358 }]);

      sent.length = 0;
      bridge.sync({ ...initial, bottomInset: undefined }, {}, send);
      expect(sent).toEqual([{ type: 'setBottomInset', px: 0 }]);
    });

    it('is replayed before the queued moves when the page starts, and not when it is 0', () => {
      const { bridge, sent, send, types } = setup(state());
      bridge.sync(state({ bottomInset: 358 }), {}, send);
      bridge.dispatch({ type: 'flyTo', center: { lat: 45.6, lng: -73.6 } });
      bridge.handleMessage({ type: 'ready' });
      expect(types().indexOf('setBottomInset')).toBeGreaterThan(-1);
      expect(types().indexOf('setBottomInset')).toBeLessThan(types().indexOf('flyTo'));

      const fresh = setup(state({ bottomInset: 0 }));
      fresh.bridge.handleMessage({ type: 'ready' });
      expect(fresh.types()).not.toContain('setBottomInset');
      expect(sent).toContainEqual({ type: 'setBottomInset', px: 358 });
    });

    it('is told again to a page that had to be started again', () => {
      const initial = state({ bottomInset: 120 });
      const { bridge, sent, send, types } = setup(initial);
      bridge.handleMessage({ type: 'ready' });
      bridge.handleMessage({ type: 'regionChange', region: region(45.5, -73.57, 14) });
      bridge.markReloading();
      bridge.sync({ ...initial, bottomInset: 300 }, {}, send);
      sent.length = 0;
      bridge.handleMessage({ type: 'ready' });
      expect(sent).toContainEqual({ type: 'setBottomInset', px: 300 });
      expect(types().indexOf('setBottomInset')).toBeLessThan(types().indexOf('setView'));
    });

    it('turns nonsense into 0', () => {
      for (const bad of [undefined, -10, Number.NaN, Number.POSITIVE_INFINITY, 0]) {
        expect(normalizeInset(bad)).toBe(0);
      }
      expect(normalizeInset(12.4)).toBe(12);
    });
  });
});

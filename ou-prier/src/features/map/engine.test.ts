import { EngineFailure, chooseEngine, watchdogShouldRun, type EngineInputs } from './engine';

describe('chooseEngine', () => {
  const ok: EngineInputs = {
    platform: 'ios',
    preference: 'system',
    nativeAvailable: true,
    failed: false,
  };

  it("uses Apple's map on an iPhone that has it, when the user did not choose OpenStreetMap", () => {
    expect(chooseEngine(ok)).toBe('apple');
  });

  it('falls back to Leaflet for every other case', () => {
    expect(chooseEngine({ ...ok, platform: 'android' })).toBe('leaflet');
    expect(chooseEngine({ ...ok, platform: 'web' })).toBe('leaflet');
    expect(chooseEngine({ ...ok, preference: 'osm' })).toBe('leaflet');
    expect(chooseEngine({ ...ok, nativeAvailable: false })).toBe('leaflet');
    expect(chooseEngine({ ...ok, failed: true })).toBe('leaflet');
  });
});

describe('EngineFailure', () => {
  it('records the first failure, warns once and tells every listener', async () => {
    const warn = jest.fn();
    const failure = new EngineFailure(warn);
    const listener = jest.fn();
    const unsubscribe = failure.subscribe(listener);
    expect(failure.getSnapshot()).toBe(false);

    failure.report('watchdog');
    failure.report('render', new Error('boom'));
    expect(failure.failed).toBe(true);
    expect(failure.getSnapshot()).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('watchdog');
    // Listeners hear about it just after, never in the middle of the caller's work.
    expect(listener).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('includes the error message in the warning', () => {
    const warn = jest.fn();
    new EngineFailure(warn).report('require', new Error('no module'));
    expect(warn.mock.calls[0][0]).toContain('require: no module');
  });
});

describe('watchdogShouldRun', () => {
  it('counts only while a laid-out map waits for MapKit with the app in front', () => {
    const base = { width: 390, height: 600, appActive: true, ready: false };
    expect(watchdogShouldRun(base)).toBe(true);
    expect(watchdogShouldRun({ ...base, ready: true })).toBe(false);
    expect(watchdogShouldRun({ ...base, appActive: false })).toBe(false);
    expect(watchdogShouldRun({ ...base, width: 0 })).toBe(false);
    expect(watchdogShouldRun({ ...base, height: 0 })).toBe(false);
  });
});

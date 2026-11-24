/**
 * Which map engine draws `PlacesMap`, decided without React so that it can be tested.
 *
 * - `apple`: Apple's MapKit through react-native-maps (`AppleMap.tsx`), iPhone only.
 * - `leaflet`: the Leaflet page in a WebView (`LeafletMap.tsx`), everywhere else and as the
 *   way back whenever the native map is not right.
 *
 * The native map is only an improvement: if anything about it fails once, every map of the
 * session switches to Leaflet and stays there (until the app is restarted).
 */

export type MapEngine = 'apple' | 'leaflet';

/** The user's choice in the settings: the phone's own map, or OpenStreetMap everywhere. */
export type MapEnginePreference = 'system' | 'osm';

export type EngineInputs = {
  platform: string;
  preference: MapEnginePreference;
  /** react-native-maps' native module is present in this app binary (Expo Go has it). */
  nativeAvailable: boolean;
  /** The native engine already failed in this session. */
  failed: boolean;
};

export function chooseEngine({
  platform,
  preference,
  nativeAvailable,
  failed,
}: EngineInputs): MapEngine {
  return platform === 'ios' && preference !== 'osm' && nativeAvailable && !failed
    ? 'apple'
    : 'leaflet';
}

/** Why the native engine was given up, for the one warning in the console. */
export type FailureReason = 'unavailable' | 'require' | 'render' | 'watchdog';

/**
 * The session-wide "the native map failed" flag. Module state on purpose: every map mounted
 * now or later reads it, and none of them may try the native map again.
 */
export class EngineFailure {
  private reason: FailureReason | null = null;
  private listeners = new Set<() => void>();

  constructor(private warn: (message: string) => void) {}

  get failed(): boolean {
    return this.reason !== null;
  }

  /** Records the first failure (later ones are ignored) and tells every mounted map. */
  report(reason: FailureReason, detail?: unknown): void {
    if (this.reason !== null) return;
    this.reason = reason;
    const suffix =
      detail instanceof Error ? `: ${detail.message}` : detail ? `: ${String(detail)}` : '';
    this.warn(
      `[map] Apple map disabled for this session (${reason}${suffix}); using the OpenStreetMap map.`,
    );
    // Told a moment later, never synchronously: a failure can be found while React renders
    // (the lazy require), and other maps must not be updated in the middle of that render.
    Promise.resolve().then(
      () => this.listeners.forEach((listener) => listener()),
      () => undefined,
    );
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): boolean => this.failed;
}

// console.warn is looked up when called, so that tests can watch it.
export const engineFailure = new EngineFailure((message) => console.warn(message));

/**
 * How long a laid-out, visible Apple map may stay without `onMapReady` before it is given up.
 *
 * react-native-maps emits `onMapReady` from MapKit's `mapViewWillStartRenderingMap:` (the
 * first time it is called): when the view starts drawing, not when map data has arrived. So
 * an offline phone still gets it, and its absence means the native view is not working.
 */
export const READY_TIMEOUT_MS = 8000;

/** The watchdog only counts time while the map can actually draw: laid out and app in front. */
export function watchdogShouldRun(state: {
  width: number;
  height: number;
  appActive: boolean;
  ready: boolean;
}): boolean {
  return !state.ready && state.appActive && state.width > 0 && state.height > 0;
}

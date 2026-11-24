import {
  Component,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type Ref,
} from 'react';
import { Platform } from 'react-native';

import { useSettings } from '@/features/settings/SettingsProvider';
import type { Bounds, LatLng } from '@/lib/geo';

import { AppleMap } from './AppleMap';
import { loadNativeMaps, nativeMapsAvailable } from './apple-native';
import { chooseEngine, engineFailure, type MapEngine, type MapEnginePreference } from './engine';
import { LeafletMap } from './LeafletMap';
import type { MapRegion, PlacesMapHandle, PlacesMapProps } from './types';

type Props = PlacesMapProps & { ref?: Ref<PlacesMapHandle> };

/**
 * Which engine an iPhone map uses right now, and the library when it is Apple's. Never throws:
 * a library that cannot be loaded is recorded as a failure and gives Leaflet.
 */
export function resolveIosEngine(preference: MapEnginePreference, failed: boolean): MapEngine {
  const wanted = chooseEngine({
    platform: Platform.OS,
    preference,
    nativeAvailable: nativeMapsAvailable(),
    failed,
  });
  if (wanted !== 'apple') return 'leaflet';
  return loadNativeMaps() ? 'apple' : 'leaflet';
}

type HandleCommand =
  | { type: 'flyTo'; center: LatLng; zoom?: number }
  | { type: 'fitBounds'; bounds: Bounds; paddingPx?: number };

/**
 * The map on iPhone: Apple's map when it can be used (`AppleMap`), otherwise — and from the
 * first failure on, for the rest of the session — the Leaflet map (`LeafletMap`).
 *
 * The screens see one map: the handle forwards to whichever engine is shown, `onReady` is
 * called once, and an engine that takes over (Apple's map gave up, or the setting changed)
 * opens where the other one was; moves Apple's map was asked for before it was ready are
 * replayed on the Leaflet map.
 */
export function PlacesMap({ ref, ...props }: Props) {
  const { settings } = useSettings();
  const failed = useSyncExternalStore(
    engineFailure.subscribe,
    engineFailure.getSnapshot,
    engineFailure.getSnapshot,
  );
  const engine = resolveIosEngine(settings.mapEngine, failed);
  const maps = engine === 'apple' ? loadNativeMaps() : null;

  const appleRef = useRef<PlacesMapHandle>(null);
  const leafletRef = useRef<PlacesMapHandle>(null);
  const engineRef = useRef<MapEngine>(engine);
  const appleReady = useRef(false);
  const readyCalled = useRef(false);
  /** Moves asked of Apple's map before it was ready: replayed on Leaflet if Apple gives up. */
  const unplayed = useRef<HandleCommand[]>([]);
  /** Where the map was looking, for an engine that takes over (failure, or a changed setting). */
  const [lastView, setLastView] = useState<{ center: LatLng; zoom: number } | null>(null);

  const forward = useCallback((command: HandleCommand) => {
    const apple = engineRef.current === 'apple';
    if (apple && !appleReady.current) unplayed.current = [...unplayed.current, command].slice(-10);
    const target = (apple ? appleRef : leafletRef).current;
    if (!target) return;
    if (command.type === 'flyTo') target.flyTo(command.center, command.zoom);
    else target.fitBounds(command.bounds, command.paddingPx);
  }, []);

  useImperativeHandle(
    ref,
    (): PlacesMapHandle => ({
      flyTo: (center, zoom) => forward({ type: 'flyTo', center, zoom }),
      fitBounds: (bounds, paddingPx) => forward({ type: 'fitBounds', bounds, paddingPx }),
    }),
    [forward],
  );

  useEffect(() => {
    const previous = engineRef.current;
    engineRef.current = engine;
    if (engine === 'apple' && previous !== 'apple') appleReady.current = false;
    if (previous === 'apple' && engine === 'leaflet') {
      // The Leaflet map was just mounted (it queues until its page is ready).
      const pending = appleReady.current ? [] : unplayed.current;
      unplayed.current = [];
      for (const command of pending) {
        if (command.type === 'flyTo') leafletRef.current?.flyTo(command.center, command.zoom);
        else leafletRef.current?.fitBounds(command.bounds, command.paddingPx);
      }
    }
  }, [engine]);

  const { onReady, onRegionChange } = props;
  const handleReady = useCallback(() => {
    if (readyCalled.current) return;
    readyCalled.current = true;
    onReady?.();
  }, [onReady]);

  const handleAppleReady = useCallback(() => {
    appleReady.current = true;
    unplayed.current = [];
    handleReady();
  }, [handleReady]);

  const handleRegion = useCallback(
    (region: MapRegion) => {
      setLastView((previous) =>
        previous &&
        previous.zoom === region.zoom &&
        previous.center.lat === region.center.lat &&
        previous.center.lng === region.center.lng
          ? previous
          : { center: region.center, zoom: region.zoom },
      );
      onRegionChange?.(region);
    },
    [onRegionChange],
  );

  if (engine === 'apple' && maps) {
    return (
      <AppleBoundary>
        <AppleMap
          {...props}
          ref={appleRef}
          maps={maps}
          initialCenter={lastView?.center ?? props.initialCenter}
          initialZoom={lastView?.zoom ?? props.initialZoom}
          onReady={handleAppleReady}
          onRegionChange={handleRegion}
        />
      </AppleBoundary>
    );
  }
  return (
    <LeafletMap
      {...props}
      ref={leafletRef}
      initialCenter={lastView?.center ?? props.initialCenter}
      initialZoom={lastView?.zoom ?? props.initialZoom}
      onReady={handleReady}
      onRegionChange={handleRegion}
    />
  );
}

/**
 * Catches a render error inside Apple's map: it is recorded as a failure (every map of the
 * session then switches to Leaflet) and nothing is drawn for the moment it takes.
 */
class AppleBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: unknown): void {
    engineFailure.report('render', error);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

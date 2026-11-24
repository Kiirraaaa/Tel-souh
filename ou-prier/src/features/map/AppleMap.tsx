import { useIsFocused } from 'expo-router';
import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react';
import {
  AppState,
  Linking,
  Pressable,
  StyleSheet,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import type MapViewType from 'react-native-maps';
import type {
  LongPressEvent,
  MapMarker as MapMarkerType,
  MapPressEvent,
  MarkerPressEvent,
  Region,
} from 'react-native-maps';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import Svg, { Circle, Path } from 'react-native-svg';

import { Material, Text } from '@/components/ui';
import { useI18n } from '@/i18n';
import { haptics } from '@/lib/haptics';
import { isValidLatLng, type Bounds, type LatLng } from '@/lib/geo';
import { useMotion } from '@/theme';

import type { NativeMaps } from './apple-native';
import {
  APPLE_MAX_MARKERS,
  MARGIN_PROBE_MIN_INSET,
  MoveTracker,
  PressFilter,
  ReadyQueue,
  RegionGate,
  appleMargins,
  planSelection,
  prepareMarkers,
  type ShownSelection,
} from './apple-core';
import { READY_TIMEOUT_MS, engineFailure, watchdogShouldRun } from './engine';
import {
  mapRegionFromApple,
  nativeRegionToShow,
  planFitBounds,
  usableInset,
  type NativeRegion,
  type Size,
} from './region';
import type {
  MapColors,
  MapMarker,
  MapMarkerKind,
  MapRegion,
  PlacesMapHandle,
  PlacesMapProps,
} from './types';

/**
 * The map on iPhone when Apple's map can be used: MapKit through react-native-maps, behind the
 * same contract as the Leaflet engine (`types.ts`). Chosen, and replaced by Leaflet when it
 * fails, in `PlacesMap.ios.tsx`; the library itself arrives as `maps` (see `apple-native.ts`).
 *
 * Every decision that can be made without a phone lives in `region.ts` and `apple-core.ts`
 * (tested). What was read in react-native-maps 1.29.11's native code (ios/AirMaps) and relied
 * on here:
 *
 * - `onMapReady` comes from MapKit's `mapViewWillStartRenderingMap:` (first call only): when
 *   the view starts drawing, not when data has loaded. `initialRegion` is applied at that same
 *   moment, and the JS `MapView` renders its children (our markers) only after it. Hence the
 *   watchdog below: no `onMapReady` 8 s after a visible, laid-out map appeared means the
 *   native view is not working, and the session switches to Leaflet.
 * - Region events are only sent after rendering started; the first one is not guaranteed, so
 *   the first region is computed from the initial centre and zoom (`RegionGate`).
 * - `animateToRegion(region, ms)`: `ms = 0` moves without animation (Reduce Motion).
 *   `fitToCoordinates` is MapKit's `setVisibleMapRect:edgePadding:animated:`.
 * - `mapPadding` sets MapKit's `layoutMargins` (`AIRMap setMapPadding:`), and nothing else:
 *   the Apple logo and the Legal link stay in the uncovered part. What MapKit then means by
 *   "region" (the whole view, or only the part inside the margins) is not in that code, so it
 *   is MEASURED: after a region change, `pointForCoordinate` (new architecture: the
 *   `RNMapsAirModule` TurboModule → `AIRMap getPointForCoordinates:` →
 *   `convertCoordinate:toPointToView:self`, i.e. points in the map view itself) says where the
 *   reported centre is drawn — in the middle of the whole view or of the uncovered part. The
 *   answer is kept for the session (`appleMargins`, `apple-core.ts`); until it is known the
 *   uncovered part is assumed. Every conversion goes through `region.ts` under that answer:
 *   reported regions become the WHOLE map plus `coveredBottom` (the contract of `types.ts`),
 *   and `flyTo` asks for the region that draws its target in the middle of the uncovered part
 *   at the zoom asked for (`nativeRegionToShow`).
 * - `fitToCoordinates` is `setVisibleMapRect:edgePadding:animated:` on a polyline through the
 *   coordinates; whether MapKit adds its layout margins to that edge padding is not in the
 *   library's code either, so with a covered bottom it is not used (`planFitBounds` computes
 *   the region instead).
 * - Markers without children and without image are MapKit's own balloons
 *   (`MKMarkerAnnotationView`). Their `displayPriority`, `zIndex` and title visibility are
 *   copied to the balloon once, when it is created: later changes are ignored by the native
 *   side, so nothing here depends on changing them.
 * - Selection: the marker's `showCallout()` / `hideCallout()` commands are MapKit's
 *   `selectAnnotation` / `deselectAnnotation`. That is the supported way to drive MapKit's own
 *   selected state (the balloon grows), so the app's `selectedId` is applied with them
 *   (`planSelection`). A marker with a `title` also opens react-native-maps' callout bubble
 *   with that title when selected; titles are therefore only given on interactive maps, where
 *   VoiceOver needs them.
 * - A tap on a marker is reported by the map's `onMarkerPress` (used), by the marker's own
 *   bubbling `onPress` (which would also reach the map's `onPress`: stopped with
 *   `stopPropagation` and filtered by `PressFilter`).
 */

type Props = PlacesMapProps & { ref?: Ref<PlacesMapHandle>; maps: NativeMaps };

type Command =
  | { type: 'flyTo'; center: LatLng; zoom?: number }
  | { type: 'fitBounds'; bounds: Bounds; paddingPx?: number };

/** Programmatic moves take about as long as a sheet settling (spec §2.6). */
const MOVE_MS = 450;
const DEFAULT_ZOOM = 14;
const OSM_COPYRIGHT_URL = 'https://www.openstreetmap.org/copyright';
/** Same pin as the Leaflet page's pick mode (`map-html.ts`). */
const PICK_PIN_COLOR = '#B42318';
const PICK_LIFT = 10;

const now = () => new Date().getTime();

function pinColorFor(kind: MapMarkerKind, colors: MapColors): string {
  switch (kind) {
    case 'mosque':
      return colors.mosque;
    case 'prayer_room':
      return colors.prayerRoom;
    case 'mine':
      return colors.mine;
    default:
      return colors.community;
  }
}

export function AppleMap({ ref, maps, style, testID, ...props }: Props) {
  const {
    markers,
    selectedId = null,
    userLocation = null,
    initialCenter,
    initialZoom,
    pickMode = false,
    interactive = true,
    colorScheme,
    colors,
    bottomInset,
    onReady,
    onRegionChange,
    onMarkerPress,
    onMapPress,
    onLongPress,
  } = props;
  const MapView = maps.default;
  const { t } = useI18n();
  const { reduceMotion, spring } = useMotion();
  const focused = useIsFocused();

  const mapRef = useRef<MapViewType>(null);
  const sizeRef = useRef<Size | null>(null);
  const lastRegion = useRef<MapRegion | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  /** Set once, from the first layout: MapKit re-applies `initialRegion` whenever it changes. */
  const [initialRegion, setInitialRegion] = useState<NativeRegion | null>(null);
  const [ready, setReady] = useState(false);
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  /** Only tracked when there are more markers than Apple's map draws. */
  const [cullCenter, setCullCenter] = useState<LatLng | null>(null);

  const [queue] = useState(() => new ReadyQueue<Command>(() => undefined));
  const [gate] = useState(() => new RegionGate<MapRegion>());
  const [presses] = useState(() => new PressFilter());
  const [moves] = useState(() => new MoveTracker());

  /** Points covered at the bottom that count (none in pick mode), for this size. */
  const coveredFor = useCallback(
    (current: Size | null) =>
      pickMode || !current ? 0 : usableInset(bottomInset ?? 0, current.height),
    [bottomInset, pickMode],
  );
  const covered = coveredFor(size);
  /** The inset in force, for answers that arrive later (measurements). */
  const coveredRef = useRef(covered);
  useEffect(() => {
    coveredRef.current = covered;
  }, [covered]);
  /** The last region MapKit reported, to convert it again once the behaviour is measured. */
  const lastNative = useRef<Region | null>(null);
  /** Bumped by every move: a measurement answered after a newer move is ignored. */
  const probeSeq = useRef(0);

  /* ---------- size and start ---------- */

  const onLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const { width, height } = event.nativeEvent.layout;
      if (!(width > 0 && height > 0)) return;
      sizeRef.current = { width, height };
      setSize((previous) =>
        previous && previous.width === width && previous.height === height
          ? previous
          : { width, height },
      );
      // The initial centre is drawn in the middle of the uncovered part, as `flyTo` does.
      setInitialRegion(
        (previous) =>
          previous ??
          nativeRegionToShow(
            initialCenter,
            initialZoom ?? DEFAULT_ZOOM,
            { width, height },
            coveredFor({ width, height }),
            appleMargins.mode,
          ),
      );
    },
    [coveredFor, initialCenter, initialZoom],
  );

  /* ---------- the imperative handle, queued until ready ---------- */

  const execute = useCallback(
    (command: Command) => {
      const map = mapRef.current;
      const current = sizeRef.current;
      if (!map || !current) return;
      try {
        if (command.type === 'flyTo') {
          if (!isValidLatLng(command.center)) return;
          const zoom =
            command.zoom != null && Number.isFinite(command.zoom)
              ? command.zoom
              : (lastRegion.current?.zoom ?? initialZoom ?? DEFAULT_ZOOM);
          const region = nativeRegionToShow(
            command.center,
            zoom,
            current,
            coveredFor(current),
            appleMargins.mode,
          );
          if (!region) return;
          moves.programmatic(now());
          map.animateToRegion(region, reduceMotion ? 0 : MOVE_MS);
          return;
        }
        const plan = planFitBounds(
          command.bounds,
          command.paddingPx,
          current,
          coveredFor(current),
          appleMargins.mode,
        );
        if (!plan) return;
        moves.programmatic(now());
        if (plan.kind === 'coordinates') {
          map.fitToCoordinates(plan.coordinates, {
            edgePadding: plan.edgePadding,
            animated: !reduceMotion,
          });
        } else {
          map.animateToRegion(plan.region, reduceMotion ? 0 : MOVE_MS);
        }
      } catch (error) {
        // A refused command must not take the screen down; the map simply stays where it is.
        console.warn('[map] Apple map command failed', error);
      }
    },
    [coveredFor, initialZoom, moves, reduceMotion],
  );

  useEffect(() => {
    queue.setRunner(execute);
  }, [queue, execute]);

  useImperativeHandle(
    ref,
    (): PlacesMapHandle => ({
      flyTo: (center, zoom) => queue.dispatch({ type: 'flyTo', center, zoom }),
      fitBounds: (bounds, paddingPx) => queue.dispatch({ type: 'fitBounds', bounds, paddingPx }),
    }),
    [queue],
  );

  /* ---------- readiness, and the watchdog ---------- */

  const handleMapReady = useCallback(() => {
    if (queue.ready) return;
    setReady(true);
    onReady?.();
    const current = sizeRef.current;
    // What MapKit would report for the initial region, until it reports one itself.
    const inset = coveredFor(current);
    const first = gate.open(
      current
        ? mapRegionFromApple(
            nativeRegionToShow(
              initialCenter,
              initialZoom ?? DEFAULT_ZOOM,
              current,
              inset,
              appleMargins.mode,
            ),
            current,
            inset,
            appleMargins.mode,
          )
        : null,
    );
    if (first) {
      lastRegion.current = first;
      onRegionChange?.(first);
    }
    queue.markReady();
  }, [coveredFor, gate, initialCenter, initialZoom, onReady, onRegionChange, queue]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) =>
      setAppActive(state === 'active'),
    );
    return () => subscription.remove();
  }, []);

  const watching = watchdogShouldRun({
    width: size?.width ?? 0,
    height: size?.height ?? 0,
    appActive: appActive && focused,
    ready,
  });
  useEffect(() => {
    if (!watching) return;
    // Restarted from zero whenever the map becomes visible again.
    const timer = setTimeout(
      () => engineFailure.report('watchdog', 'no onMapReady'),
      READY_TIMEOUT_MS,
    );
    return () => clearTimeout(timer);
  }, [watching]);

  /* ---------- regions ---------- */

  // Pick-mode pin: lifts while the map moves, settles with the snappy spring when it stops.
  const lift = useSharedValue(0);
  const pinStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -PICK_LIFT * lift.get() }],
  }));
  const groundStyle = useAnimatedStyle(() => ({
    opacity: 0.25 + 0.35 * lift.get(),
    transform: [{ scale: 1 + 0.3 * lift.get() }],
  }));

  const onRegionChangeStart = useCallback(() => {
    probeSeq.current += 1;
    moves.start(now(), queue.ready);
    if (pickMode) lift.set(withSpring(1, spring('micro')));
  }, [lift, moves, pickMode, queue, spring]);

  const onRegionChangeComplete = useCallback(
    (native: Region) => {
      const { settle, haptic } = moves.complete();
      if (pickMode && settle) {
        lift.set(withSpring(0, spring('snappy')));
        if (haptic) haptics.snap();
      }
      const current = sizeRef.current;
      const inset = coveredRef.current;
      const region = mapRegionFromApple(native, current, inset, appleMargins.mode);
      if (!region) return;
      lastNative.current = native;
      lastRegion.current = region;
      if (markers.length > APPLE_MAX_MARKERS) setCullCenter(region.center);
      const out = gate.offer(region);
      if (out) onRegionChange?.(out);

      // Until it is known, measure where MapKit draws the centre it just reported.
      const map = mapRef.current;
      if (
        appleMargins.known ||
        !current ||
        inset < MARGIN_PROBE_MIN_INSET ||
        typeof map?.pointForCoordinate !== 'function'
      ) {
        return;
      }
      probeSeq.current += 1;
      const seq = probeSeq.current;
      let measurement: ReturnType<MapViewType['pointForCoordinate']>;
      try {
        measurement = map.pointForCoordinate({
          latitude: native.latitude,
          longitude: native.longitude,
        });
      } catch {
        // The native call itself was refused: keep the assumption, never break the map for it.
        return;
      }
      measurement
        .then((point) => {
          // A newer move, another inset or another size: this answer says nothing any more.
          if (seq !== probeSeq.current || coveredRef.current !== inset) return;
          const latest = sizeRef.current;
          if (!latest || latest.width !== current.width || latest.height !== current.height) {
            return;
          }
          if (!mapRef.current) return;
          if (!appleMargins.observe(point, current, inset)) return;
          // The behaviour was not the one assumed: say again where the map really is.
          if (lastNative.current !== native) return;
          const fixed = mapRegionFromApple(native, current, inset, appleMargins.mode);
          if (!fixed) return;
          lastRegion.current = fixed;
          const again = gate.offer(fixed);
          if (again) onRegionChange?.(again);
        })
        .catch(() => {
          // Not available (old architecture, view not registered yet): keep the assumption.
        });
    },
    [gate, lift, markers.length, moves, onRegionChange, pickMode, spring],
  );

  /* ---------- taps ---------- */

  const tapped = useRef<string | null>(null);
  const [tapCount, setTapCount] = useState(0);

  const handleMarkerPress = useCallback(
    (event: MarkerPressEvent) => {
      const id = event.nativeEvent?.id;
      if (typeof id !== 'string' || !id || !presses.marker(id, now())) return;
      tapped.current = id;
      // Re-render with the app's answer (batched with it), then reconcile MapKit's selection.
      setTapCount((count) => count + 1);
      onMarkerPress?.(id);
    },
    [onMarkerPress, presses],
  );

  const handlePress = useCallback(
    (event: MapPressEvent) => {
      const nativeEvent = event.nativeEvent as MapPressEvent['nativeEvent'] & { id?: unknown };
      if (!presses.map(now(), nativeEvent)) return;
      const position = {
        lat: nativeEvent.coordinate?.latitude,
        lng: nativeEvent.coordinate?.longitude,
      };
      if (isValidLatLng(position)) onMapPress?.(position);
    },
    [onMapPress, presses],
  );

  const handleLongPress = useCallback(
    (event: LongPressEvent) => {
      const coordinate = event.nativeEvent?.coordinate;
      const position = { lat: coordinate?.latitude, lng: coordinate?.longitude };
      if (isValidLatLng(position)) onLongPress?.(position);
    },
    [onLongPress],
  );

  /* ---------- markers and selection ---------- */

  const shown = useMemo(
    () =>
      pickMode ? [] : prepareMarkers(markers, { center: cullCenter ?? initialCenter, selectedId }),
    [pickMode, markers, cullCenter, initialCenter, selectedId],
  );

  const instances = useRef(new Map<string, MapMarkerType>());
  const register = useCallback((id: string, instance: MapMarkerType | null) => {
    if (instance) instances.current.set(id, instance);
    else if (instances.current.get(id)) instances.current.delete(id);
  }, []);

  const shownSelection = useRef<ShownSelection>({ id: null, instance: null });
  useEffect(() => {
    if (!ready) return;
    const next = {
      id: selectedId,
      instance: selectedId ? (instances.current.get(selectedId) ?? null) : null,
    };
    const plan = planSelection(shownSelection.current, next, tapped.current);
    tapped.current = null;
    try {
      for (const id of plan.deselect) instances.current.get(id)?.hideCallout();
      if (plan.select) instances.current.get(plan.select)?.showCallout();
    } catch (error) {
      console.warn('[map] Apple map selection failed', error);
    }
    shownSelection.current = next;
  }, [ready, selectedId, shown, tapCount]);

  // The same usable inset as every conversion (none in pick mode, as before).
  const mapPadding = useMemo(() => ({ top: 0, left: 0, right: 0, bottom: covered }), [covered]);

  const showCredit = shown.length > 0 && !pickMode;
  const openCopyright = useCallback(() => {
    void Linking.openURL(OSM_COPYRIGHT_URL).catch(() => undefined);
  }, []);

  return (
    <View
      style={[
        styles.container,
        { backgroundColor: colors.background },
        !interactive && styles.inert,
        style,
      ]}
      onLayout={onLayout}
      testID={testID}>
      {size ? (
        <MapView
          ref={mapRef}
          style={StyleSheet.absoluteFill}
          initialRegion={initialRegion ?? undefined}
          mapType="mutedStandard"
          userInterfaceStyle={colorScheme}
          showsUserLocation={userLocation != null}
          followsUserLocation={false}
          // North stays up, as on the Leaflet map: the screens' own maths (what the sheet
          // hides, where the visible centre is) assumes it, and MapKit would draw its compass
          // under the floating controls, where it could not be tapped to turn the map back.
          showsCompass={false}
          showsScale={false}
          pitchEnabled={false}
          rotateEnabled={false}
          scrollEnabled={interactive}
          zoomEnabled={interactive}
          mapPadding={mapPadding}
          onMapReady={handleMapReady}
          onRegionChangeStart={onRegionChangeStart}
          onRegionChangeComplete={onRegionChangeComplete}
          onPress={handlePress}
          onLongPress={handleLongPress}
          onMarkerPress={handleMarkerPress}>
          {shown.map((marker) => (
            <AppleMarker
              key={marker.id}
              Marker={maps.Marker}
              marker={marker}
              color={pinColorFor(marker.kind, colors)}
              titled={interactive}
              register={register}
            />
          ))}
        </MapView>
      ) : null}

      {pickMode ? (
        <View style={styles.pickLayer}>
          <Animated.View style={[styles.ground, groundStyle]} />
          <Animated.View style={[styles.pin, pinStyle]}>
            <Svg width={44} height={48} viewBox="0 0 44 48">
              <Path
                d="M22 46C22 46 8.5 30 8.5 18a13.5 13.5 0 1 1 27 0C35.5 30 22 46 22 46z"
                fill={PICK_PIN_COLOR}
                stroke="#fff"
                strokeWidth={2}
              />
              <Circle cx={22} cy={18} r={5} fill="#fff" />
            </Svg>
          </Animated.View>
        </View>
      ) : null}

      {showCredit ? (
        <View style={[styles.creditRow, { bottom: Math.max(0, bottomInset ?? 0) + 6 }]}>
          <Pressable
            onPress={openCopyright}
            accessibilityRole="link"
            accessibilityLabel="© OpenStreetMap"
            accessibilityHint={t('privacy.osmCopyright')}
            hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }}>
            <Material interactive style={styles.credit}>
              <Text variant="caption2" color="textSecondary" maxFontSizeMultiplier={1.4}>
                © OpenStreetMap
              </Text>
            </Material>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

type MarkerProps = {
  Marker: NativeMaps['Marker'];
  marker: MapMarker;
  color: string;
  /** Titles open a callout bubble when selected: only where VoiceOver needs them. */
  titled: boolean;
  register: (id: string, instance: MapMarkerType | null) => void;
};

/**
 * One place, as MapKit's own balloon: no child view (each would be a native view of its own),
 * `identifier` = id, the name as title (VoiceOver reads it), colour by kind.
 */
const AppleMarker = memo(
  function AppleMarker({ Marker, marker, color, titled, register }: MarkerProps) {
    const { id } = marker;
    const coordinate = useMemo(
      () => ({ latitude: marker.lat, longitude: marker.lng }),
      [marker.lat, marker.lng],
    );
    const attach = useCallback(
      (instance: MapMarkerType | null) => register(id, instance),
      [id, register],
    );
    return (
      <Marker
        ref={attach}
        identifier={id}
        coordinate={coordinate}
        title={titled && marker.label ? marker.label : undefined}
        pinColor={color}
        displayPriority="high"
        stopPropagation
      />
    );
  },
  (a, b) =>
    a.Marker === b.Marker &&
    a.color === b.color &&
    a.titled === b.titled &&
    a.register === b.register &&
    a.marker.id === b.marker.id &&
    a.marker.lat === b.marker.lat &&
    a.marker.lng === b.marker.lng &&
    a.marker.label === b.marker.label,
);

const styles = StyleSheet.create({
  container: {
    flex: 1,
    overflow: 'hidden',
  },
  /** A preview map lets touches through to whatever is underneath (the scrolling page). */
  inert: {
    pointerEvents: 'none',
  },
  pickLayer: {
    ...StyleSheet.absoluteFill,
    pointerEvents: 'none',
    alignItems: 'center',
    justifyContent: 'center',
  },
  /** The pin's tip (x 22, y 46 of 44 × 48) sits exactly on the centre of the map. */
  pin: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: 44,
    height: 48,
    marginLeft: -22,
    marginTop: -46,
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 2 },
  },
  /** The soft shadow left on the ground under the tip; it spreads while the pin is lifted. */
  ground: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: 12,
    height: 4,
    marginLeft: -6,
    marginTop: -2,
    borderRadius: 6,
    backgroundColor: '#000',
  },
  creditRow: {
    position: 'absolute',
    pointerEvents: 'box-none',
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  credit: {
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
});

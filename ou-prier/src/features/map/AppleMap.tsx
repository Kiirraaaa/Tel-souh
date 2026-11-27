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
  APPLE_POI_CATEGORIES,
  CentreTracker,
  MoveTracker,
  PressFilter,
  ReadyQueue,
  RegionGate,
  planSelection,
  prepareMarkers,
  type ShownSelection,
} from './apple-core';
import { APPLE_PIN_CANVAS, APPLE_PIN_IMAGES, APPLE_PIN_TIP } from './apple-pins.generated';
import { READY_TIMEOUT_MS, engineFailure, watchdogShouldRun } from './engine';
import {
  mapKitPadding,
  mapRegionFromApple,
  modelFrame,
  nativeRegionToShow,
  planFitBounds,
  sanitizeBars,
  usableInset,
  type MapKitFrame,
  type NativeRegion,
  type Size,
  type SystemBars,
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
 * on here — and what the first screenshot from an iPhone (iOS 26) showed:
 *
 * - `onMapReady` comes from MapKit's `mapViewWillStartRenderingMap:` (first call only): when
 *   the view starts drawing, not when data has loaded. `initialRegion` is applied at that same
 *   moment, and the JS `MapView` renders its children (our markers) only after it. Hence the
 *   watchdog below: no `onMapReady` 8 s after a visible, laid-out map appeared means the
 *   native view is not working, and the session switches to Leaflet.
 * - Region events are only sent after rendering started; the first one is not guaranteed, so
 *   the first region is computed from the initial centre and zoom (`RegionGate`).
 * - `animateToRegion(region, ms)`: `ms = 0` moves without animation (Reduce Motion).
 * - Margins. `mapPadding` only sets UIKit's `layoutMargins` (`AIRMap setMapPadding:`), and
 *   UIKit adds the view's safe area to them (the library never touches
 *   `insetsLayoutMarginsFromSafeArea`). MapKit keeps its logo and Legal link inside the
 *   margins and draws the centre of its region in the middle of what lies inside them. The
 *   screenshot showed Apple's logo about one tab bar (≈ 90 pt) above the sheet: the bar was
 *   counted twice. So: the screens say what the system's bars cover (`systemBars`), MapKit gets
 *   only what the sheet covers beyond the bottom bar (`mapKitPadding`), and every conversion
 *   takes the height at which MapKit draws its centre (`region.ts`). That height is modelled
 *   (`modelFrame`) and then MEASURED for this map: after a region change,
 *   `pointForCoordinate` (new architecture: the `RNMapsAirModule` TurboModule →
 *   `AIRMap getPointForCoordinates:` → `convertCoordinate:toPointToView:self`, points in the
 *   map view itself) says where the reported centre is drawn (`CentreTracker`, two agreeing
 *   readings, forgotten when the size or the bars change).
 * - Reported regions are the WHOLE map (centre = the point drawn at mid-height) plus
 *   `coveredBottom`. In pick mode that point is under the pin's tip, so the saved position is
 *   the one under the pin even though a transparent header pushes MapKit's centre down; there
 *   a report waits for the measurement of its move (or 300 ms), so that each move is reported
 *   once (`add.tsx` counts them).
 * - `flyTo` and the initial region ask for a latitude span of only half of what fits inside
 *   the margins (`LATITUDE_SLACK`): MapKit (`regionThatFits:`) grows the span that is too
 *   small, so the longitude span decides and the zoom that comes back is the one asked for.
 *   `fitToCoordinates` (`setVisibleMapRect:edgePadding:animated:`) is only used on a map with
 *   no margin at all; otherwise `planFitBounds` computes the region.
 * - Apple's points of interest are limited to `APPLE_POI_CATEGORIES` (`AIRMap
 *   setPointsOfInterestFilter:` copies the map's configuration, set just before from
 *   `mapType`, and replaces its filter).
 * - Pins (`APPLE_PIN_STYLE`). 'image': the Leaflet artwork as PNG files
 *   (`scripts/build-map-pins.mjs`, `apple-pins.generated.ts`). A marker with an `image` and no
 *   child is its own `MKAnnotationView` (`AIRMapMarker getAnnotationView`); MapKit centres the
 *   image on the coordinate and `centerOffset` moves it (`anchor` is Google-only), so the
 *   offset puts the tip on the coordinate. The image is loaded by URL (`setImageSrc:`, Metro's
 *   URL in Expo Go: expo-asset picks the file of the screen's scale) and decoded at the
 *   screen's scale, at the size of the image it replaces: hence one canvas for both states.
 *   `zIndex` and `displayPriority` are set on that view directly, so they follow selection.
 *   'balloon': MapKit's own `MKMarkerAnnotationView`, whose priority and colour are copied
 *   once, when created.
 * - Selection: the marker's `showCallout()` / `hideCallout()` commands are MapKit's
 *   `selectAnnotation` / `deselectAnnotation`; the app's `selectedId` is applied with them
 *   (`planSelection`), which also keeps the selected pin above the others
 *   (`showCalloutView` raises its z index). react-native-maps opens its callout bubble on
 *   selection whenever a marker has a `title` or `description` (`shouldShowCalloutView`), so
 *   image pins have neither: no bubble — and no name for VoiceOver either, which the library
 *   offers no other way to give (the `accessibilityLabel` of the Fabric marker stays on a view
 *   that is not on the map). The sheet's list says the same places.
 * - A tap on a marker is reported by the map's `onMarkerPress` (used), by the marker's own
 *   bubbling `onPress` (which would also reach the map's `onPress`: stopped with
 *   `stopPropagation` and filtered by `PressFilter`), for an image pin as for a balloon (both
 *   get the library's tap recogniser).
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
/** How each place is drawn: our own pins (the Leaflet artwork), or MapKit's balloons. */
const APPLE_PIN_STYLE: 'image' | 'balloon' = 'image';
/** The image's centre is put on the coordinate; this moves it so that the tip is there. */
const PIN_CENTER_OFFSET = {
  x: APPLE_PIN_CANVAS.width / 2 - APPLE_PIN_TIP.x,
  y: APPLE_PIN_CANVAS.height / 2 - APPLE_PIN_TIP.y,
};
/** In pick mode a report waits at most this long for the measurement of its move. */
const PICK_REPORT_WAIT_MS = 300;
const POI_FILTER = [...APPLE_POI_CATEGORIES];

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
    systemBars,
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
  /** Where MapKit draws its centre, measured for this map. */
  const [centres] = useState(() => new CentreTracker());
  const barsTop = systemBars?.top ?? 0;
  const barsBottom = systemBars?.bottom ?? 0;

  /** Points covered at the bottom that count (none in pick mode), for this size. */
  const coveredFor = useCallback(
    (current: Size | null) =>
      pickMode || !current ? 0 : usableInset(bottomInset ?? 0, current.height),
    [bottomInset, pickMode],
  );
  /** Everything a conversion needs for a view of this size: inset, bars, padding, MapKit's frame. */
  const layoutFor = useCallback(
    (current: Size) => {
      const covered = coveredFor(current);
      const bars = sanitizeBars({ top: barsTop, bottom: barsBottom }, current.height);
      const padding = mapKitPadding(covered, bars, current.height);
      const frame: MapKitFrame = {
        centreY: centres.centreY(current, bars, padding, covered),
        fitHeight: modelFrame(current, covered, bars).fitHeight,
      };
      return { covered, bars, padding, frame };
    },
    [barsBottom, barsTop, centres, coveredFor],
  );
  const padding = size
    ? mapKitPadding(
        coveredFor(size),
        sanitizeBars({ top: barsTop, bottom: barsBottom }, size.height),
        size.height,
      )
    : 0;
  /** What is in force, for answers that arrive later (measurements). */
  const inForce = useRef<{ padding: number; bars: SystemBars | null }>({ padding, bars: null });
  useEffect(() => {
    inForce.current = {
      padding,
      bars: size ? sanitizeBars({ top: barsTop, bottom: barsBottom }, size.height) : null,
    };
  }, [barsBottom, barsTop, padding, size]);
  /** The last region MapKit reported, to convert it again once the centre is measured. */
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
      // The initial centre is drawn in the middle of the uncovered part (under the pin's tip
      // in pick mode), as `flyTo` does.
      setInitialRegion((previous) => {
        if (previous) return previous;
        const layout = layoutFor({ width, height });
        return nativeRegionToShow(
          initialCenter,
          initialZoom ?? DEFAULT_ZOOM,
          { width, height },
          layout.covered,
          layout.frame,
        );
      });
    },
    [initialCenter, initialZoom, layoutFor],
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
          const layout = layoutFor(current);
          const region = nativeRegionToShow(
            command.center,
            zoom,
            current,
            layout.covered,
            layout.frame,
          );
          if (!region) return;
          moves.programmatic(now());
          map.animateToRegion(region, reduceMotion ? 0 : MOVE_MS);
          return;
        }
        const layout = layoutFor(current);
        // MapKit's own fit only on a map without any margin (see `planFitBounds`).
        const plain = layout.covered === 0 && layout.bars.top === 0 && layout.bars.bottom === 0;
        const plan = planFitBounds(
          command.bounds,
          command.paddingPx,
          current,
          layout.covered,
          plain ? null : layout.frame,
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
    [initialZoom, layoutFor, moves, reduceMotion],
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
    let fallback: MapRegion | null = null;
    if (current) {
      const layout = layoutFor(current);
      fallback = mapRegionFromApple(
        nativeRegionToShow(
          initialCenter,
          initialZoom ?? DEFAULT_ZOOM,
          current,
          layout.covered,
          layout.frame,
        ),
        current,
        layout.covered,
        layout.frame.centreY,
      );
    }
    const first = gate.open(fallback);
    if (first) {
      lastRegion.current = first;
      onRegionChange?.(first);
    }
    queue.markReady();
  }, [gate, initialCenter, initialZoom, layoutFor, onReady, onRegionChange, queue]);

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
      if (!current) return;
      const layout = layoutFor(current);
      const region = mapRegionFromApple(native, current, layout.covered, layout.frame.centreY);
      if (!region) return;
      lastNative.current = native;
      lastRegion.current = region;
      if (markers.length > APPLE_MAX_MARKERS) setCullCenter(region.center);
      const send = (next: MapRegion) => {
        const out = gate.offer(next);
        if (out) onRegionChange?.(out);
      };

      // Until it is known for this padding, measure where MapKit draws the centre it reported.
      const map = mapRef.current;
      let measurement: ReturnType<MapViewType['pointForCoordinate']> | null = null;
      if (
        !centres.known(current, layout.bars, layout.padding) &&
        typeof map?.pointForCoordinate === 'function'
      ) {
        try {
          measurement = map.pointForCoordinate({
            latitude: native.latitude,
            longitude: native.longitude,
          });
        } catch {
          // The native call itself was refused: keep the model, never break the map for it.
          measurement = null;
        }
      }
      if (!measurement) {
        send(region);
        return;
      }
      probeSeq.current += 1;
      const seq = probeSeq.current;
      // In pick mode each move is reported once: with the measured centre when it comes in time.
      let sent = !pickMode;
      if (!sent) {
        // Sent once, below or after the wait, whichever comes first.
        setTimeout(() => {
          if (sent || seq !== probeSeq.current) return;
          sent = true;
          send(region);
        }, PICK_REPORT_WAIT_MS);
      } else {
        send(region);
      }
      measurement
        .then((point) => {
          // A newer move, another padding, other bars or another size: it says nothing any more.
          const latest = sizeRef.current;
          const force = inForce.current;
          if (
            seq !== probeSeq.current ||
            !mapRef.current ||
            !latest ||
            latest.width !== current.width ||
            latest.height !== current.height ||
            force.padding !== layout.padding ||
            force.bars?.top !== layout.bars.top ||
            force.bars?.bottom !== layout.bars.bottom
          ) {
            return;
          }
          const changed = centres.observe(
            point,
            current,
            layout.bars,
            layout.padding,
            layout.covered,
          );
          if (lastNative.current !== native) return;
          const fixed = changed
            ? mapRegionFromApple(
                native,
                current,
                layout.covered,
                centres.centreY(current, layout.bars, layout.padding, layout.covered),
              )
            : null;
          if (fixed) lastRegion.current = fixed;
          if (!sent) {
            sent = true;
            send(fixed ?? region);
          } else if (fixed && !pickMode) {
            // The centre was not where the model said: say again where the map really is.
            send(fixed);
          }
        })
        .catch(() => {
          // Not available (old architecture, view not registered yet): keep the model.
        });
    },
    [centres, gate, layoutFor, lift, markers.length, moves, onRegionChange, pickMode, spring],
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

  // Only what the sheet covers beyond the bottom bar: UIKit adds the bars itself.
  const mapPadding = useMemo(() => ({ top: 0, left: 0, right: 0, bottom: padding }), [padding]);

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
          pointsOfInterestFilter={POI_FILTER}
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
              scheme={colorScheme}
              selected={marker.id === selectedId}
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
  scheme: 'light' | 'dark';
  selected: boolean;
  /** Balloons only: a title opens a callout bubble when selected, so only where VoiceOver needs it. */
  titled: boolean;
  register: (id: string, instance: MapMarkerType | null) => void;
};

/**
 * One place, without child views (each would be a native view of its own), `identifier` = id.
 * 'image': our pin, tip on the coordinate, the selected image on top of the others, no title
 * (it would bring react-native-maps' callout bubble). 'balloon': MapKit's own balloon, colour
 * by kind, the name as title.
 */
const AppleMarker = memo(
  function AppleMarker({ Marker, marker, color, scheme, selected, titled, register }: MarkerProps) {
    const { id } = marker;
    const coordinate = useMemo(
      () => ({ latitude: marker.lat, longitude: marker.lng }),
      [marker.lat, marker.lng],
    );
    const attach = useCallback(
      (instance: MapMarkerType | null) => register(id, instance),
      [id, register],
    );
    if (APPLE_PIN_STYLE === 'image') {
      const images = APPLE_PIN_IMAGES[scheme][marker.kind];
      return (
        <Marker
          ref={attach}
          identifier={id}
          coordinate={coordinate}
          image={selected ? images.selected : images.normal}
          centerOffset={PIN_CENTER_OFFSET}
          zIndex={selected ? 1 : 0}
          displayPriority={selected ? 'required' : 'high'}
          stopPropagation
        />
      );
    }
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
    a.scheme === b.scheme &&
    a.selected === b.selected &&
    a.titled === b.titled &&
    a.register === b.register &&
    a.marker.id === b.marker.id &&
    a.marker.kind === b.marker.kind &&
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

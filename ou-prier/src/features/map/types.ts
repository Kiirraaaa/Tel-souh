import type { StyleProp, ViewStyle } from 'react-native';

import type { Bounds, LatLng } from '@/lib/geo';

/**
 * Public contract of the map component. The same props work on iOS, Android and web.
 * Two engines implement it: Leaflet inside a WebView (Android, and iPhone as the fallback) or
 * an iframe (web), and Apple's MapKit on iPhone (`AppleMap.tsx`, chosen in `PlacesMap.ios.tsx`).
 */

/** Drives the marker colour and glyph. */
export type MapMarkerKind = 'mosque' | 'prayer_room' | 'community' | 'mine';

export type MapMarker = {
  id: string;
  lat: number;
  lng: number;
  kind: MapMarkerKind;
  /** Place name, used as the marker's accessible title. */
  label?: string;
};

export type MapRegion = {
  center: LatLng;
  zoom: number;
  bounds: Bounds;
  /**
   * Points that were covered at the bottom (`bottomInset`) when the map drew this view, when
   * the engine says so (Leaflet). Centre and bounds are always those of the whole map.
   */
  coveredBottom?: number;
};

export type MapTileConfig = {
  /** Raster XYZ template, e.g. `https://tile.openstreetmap.org/{z}/{x}/{y}.png`. */
  urlTemplate: string;
  /** HTML shown in the attribution control (links allowed). */
  attribution: string;
  maxZoom: number;
  /** Leaflet `subdomains` option when the template contains `{s}`. */
  subdomains?: string;
};

export type MapColors = {
  mosque: string;
  prayerRoom: string;
  community: string;
  mine: string;
  user: string;
  /** Ring drawn around the selected marker. */
  selection: string;
  /** Page background visible while tiles load. */
  background: string;
};

export type PlacesMapProps = {
  markers: readonly MapMarker[];
  /** The marker to highlight, or null. */
  selectedId?: string | null;
  /** Shows the blue "you are here" dot (with an accuracy circle when `accuracy` is given, in metres). */
  userLocation?: (LatLng & { accuracy?: number | null }) | null;
  /** Used once, when the map is created. Later moves go through the imperative handle. */
  initialCenter: LatLng;
  initialZoom?: number;
  /**
   * When true the map shows a fixed pin in its centre and hides the markers: the user drags the
   * map under the pin to choose a position. `onRegionChange` reports the chosen centre.
   */
  pickMode?: boolean;
  /** When false the map ignores gestures (used for small preview maps). Default true. */
  interactive?: boolean;
  colorScheme: 'light' | 'dark';
  colors: MapColors;
  /** Raster tiles of the Leaflet engine (Apple's map draws its own base map). */
  tiles: MapTileConfig;
  /** Fired once the map is ready; the first `onRegionChange` follows immediately. */
  onReady?: () => void;
  /** Fired after the map stops moving (and once at start). */
  onRegionChange?: (region: MapRegion) => void;
  onMarkerPress?: (id: string) => void;
  /** A tap on the map background (not on a marker). */
  onMapPress?: (position: LatLng) => void;
  onLongPress?: (position: LatLng) => void;
  /**
   * Fired once when the base map cannot be loaded (offline, or the tile server refuses).
   * Leaflet engine only: Apple's map shows its own placeholder and never calls it.
   */
  onTileError?: () => void;
  /** Language of the page, for screen readers ("fr", "en"). */
  lang?: string;
  /**
   * Points of the map covered at the bottom by a sheet; the map keeps its logo, legal notice
   * and the targets of `flyTo`/`fitBounds` in the part that is not covered. The reported
   * region stays the whole map. Pass a settled value (it is sent to the page when it changes),
   * never one that changes on every frame. 0 or absent: nothing is covered.
   */
  bottomInset?: number;
  /**
   * Points at the top and at the bottom of the map view that lie under the system's bars:
   * status bar or a transparent header at the top; tab bar and home indicator at the bottom.
   * Apple's map only (UIKit adds them to MapKit's margins, see `region.ts`); the Leaflet engine
   * ignores them. Absent: 0 / 0 (a preview inside a page).
   */
  systemBars?: { top: number; bottom: number };
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/** Imperative controls, obtained with a ref on `<PlacesMap>`. Calls before `onReady` are queued. */
export type PlacesMapHandle = {
  /** Animated move. Keeps the current zoom when `zoom` is omitted. */
  flyTo: (center: LatLng, zoom?: number) => void;
  fitBounds: (bounds: Bounds, paddingPx?: number) => void;
};

/* ------------------------------------------------------------------------------------------ */
/* Messages exchanged with the HTML page. Both directions carry JSON-serialisable objects.     */
/* ------------------------------------------------------------------------------------------ */

/** Sent by the app to the page. */
export type MapCommand =
  | { type: 'setMarkers'; markers: readonly MapMarker[] }
  | { type: 'setSelected'; id: string | null }
  | { type: 'setUserLocation'; location: (LatLng & { accuracy?: number | null }) | null }
  | { type: 'setPickMode'; enabled: boolean }
  | { type: 'setInteractive'; enabled: boolean }
  | { type: 'setTheme'; colorScheme: 'light' | 'dark'; colors: MapColors }
  /** Points covered at the bottom (see `PlacesMapProps.bottomInset`). */
  | { type: 'setBottomInset'; px: number }
  | { type: 'flyTo'; center: LatLng; zoom?: number }
  /** Moves at once, without animation (restoring the view after the page restarted). */
  | { type: 'setView'; center: LatLng; zoom: number }
  | { type: 'fitBounds'; bounds: Bounds; paddingPx?: number };

/** Sent by the page to the app. */
export type MapEvent =
  | { type: 'ready' }
  | { type: 'regionChange'; region: MapRegion }
  | { type: 'markerPress'; id: string }
  | { type: 'mapPress'; position: LatLng }
  | { type: 'longPress'; position: LatLng }
  | { type: 'error'; message: string };

import type { StyleProp, ViewStyle } from 'react-native';

import type { Bounds, LatLng } from '@/lib/geo';

/**
 * Public contract of the map component. The same props work on iOS, Android and web;
 * the implementation renders Leaflet inside a WebView (native) or an iframe (web).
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
  tiles: MapTileConfig;
  /** Fired once Leaflet is ready; the first `onRegionChange` follows immediately. */
  onReady?: () => void;
  /** Fired after the map stops moving (and once at start). */
  onRegionChange?: (region: MapRegion) => void;
  onMarkerPress?: (id: string) => void;
  /** A tap on the map background (not on a marker). */
  onMapPress?: (position: LatLng) => void;
  onLongPress?: (position: LatLng) => void;
  /** Fired once when the base map cannot be loaded (offline, or the tile server refuses). */
  onTileError?: () => void;
  /** Language of the page, for screen readers ("fr", "en"). */
  lang?: string;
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

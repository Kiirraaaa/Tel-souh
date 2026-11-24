import { isValidLatLng, type LatLng } from '@/lib/geo';

import type {
  MapColors,
  MapCommand,
  MapEvent,
  MapMarker,
  MapRegion,
  PlacesMapProps,
} from './types';

/**
 * The half of the map bridge that lives in the app, without any React in it: validating what
 * the page says, deciding which commands to send it, and replaying the state when the page
 * (re)starts. Kept free of React so that it can be tested as plain code.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

function parseRegion(value: unknown): MapRegion | null {
  if (!isRecord(value) || !isRecord(value.center) || !isRecord(value.bounds)) return null;
  const { center, bounds, zoom } = value;
  const numbers = [bounds.south, bounds.north, bounds.west, bounds.east, zoom];
  if (!isValidLatLng({ lat: center.lat, lng: center.lng })) return null;
  if (!numbers.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  const region: MapRegion = {
    center: { lat: center.lat as number, lng: center.lng as number },
    zoom: zoom as number,
    bounds: {
      south: bounds.south as number,
      north: bounds.north as number,
      west: bounds.west as number,
      east: bounds.east as number,
    },
  };
  const covered = value.coveredBottom;
  if (typeof covered === 'number' && Number.isFinite(covered) && covered >= 0) {
    region.coveredBottom = covered;
  }
  return region;
}

/**
 * Validates a message coming from the page. The page is our own code, but it renders
 * third-party tiles and user-written names, so its messages are checked like any other input.
 */
export function parseMapEvent(raw: unknown): MapEvent | null {
  let data = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!isRecord(data) || typeof data.type !== 'string') return null;

  switch (data.type) {
    case 'ready':
      return { type: 'ready' };
    case 'regionChange': {
      const region = parseRegion(data.region);
      return region ? { type: 'regionChange', region } : null;
    }
    case 'markerPress':
      return typeof data.id === 'string' && data.id ? { type: 'markerPress', id: data.id } : null;
    case 'mapPress':
    case 'longPress': {
      const position = data.position;
      if (!isRecord(position) || !isValidLatLng({ lat: position.lat, lng: position.lng })) {
        return null;
      }
      return {
        type: data.type,
        position: { lat: position.lat as number, lng: position.lng as number },
      };
    }
    case 'error':
      return {
        type: 'error',
        message: typeof data.message === 'string' ? data.message.slice(0, 200) : '',
      };
    default:
      return null;
  }
}

/** JavaScript that delivers a command to the page; used with WebView.injectJavaScript. */
export function commandScript(command: MapCommand): string {
  // The two Unicode line separators are valid inside JSON but end a line of JavaScript.
  // (Built from their code points so that no tool can turn an escape into the raw character.)
  const lineSeparator = new RegExp(String.fromCharCode(0x2028), 'g');
  const paragraphSeparator = new RegExp(String.fromCharCode(0x2029), 'g');
  const json = JSON.stringify(command)
    .replace(lineSeparator, '\\u2028')
    .replace(paragraphSeparator, '\\u2029');
  return `window.__ouPrierMap&&window.__ouPrierMap.receive(${json});true;`;
}

/** Everything the page must reflect; rebuilt from the component's props on each render. */
export type BridgeState = {
  markers: readonly MapMarker[];
  selectedId: string | null;
  userLocation: (LatLng & { accuracy?: number | null }) | null;
  pickMode: boolean;
  interactive: boolean;
  colorScheme: 'light' | 'dark';
  colors: MapColors;
  /** Points of the map covered at the bottom; absent means 0. */
  bottomInset?: number;
};

/** The inset as the page should get it: a whole, non-negative number of points. */
export function normalizeInset(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

export type BridgeCallbacks = Pick<
  PlacesMapProps,
  'onReady' | 'onRegionChange' | 'onMarkerPress' | 'onMapPress' | 'onLongPress' | 'onTileError'
>;

export type SendCommand = (command: MapCommand) => void;

/**
 * Keeps the page in step with the app.
 *
 * - Nothing is sent before the page says it is ready; the whole state is sent at that moment.
 * - Afterwards only what changed is sent.
 * - If the page has to be started again (the system may kill a WebView's process to free
 *   memory), `markReloading()` puts the bridge back in waiting mode and the next "ready"
 *   replays the state and returns the map to where the user was looking.
 */
export class MapBridge {
  private ready = false;
  private pending: MapCommand[] = [];
  private lastRegion: MapRegion | null = null;
  private viewToRestore: MapRegion | null = null;
  private callbacks: BridgeCallbacks = {};

  constructor(
    private state: BridgeState,
    private send: SendCommand,
  ) {}

  /** Call after every render with the latest props: sends what changed since the last call. */
  sync(state: BridgeState, callbacks: BridgeCallbacks, send: SendCommand): void {
    const previous = this.state;
    this.state = state;
    this.callbacks = callbacks;
    this.send = send;
    if (!this.ready) return;

    if (state.colorScheme !== previous.colorScheme || state.colors !== previous.colors) {
      send({ type: 'setTheme', colorScheme: state.colorScheme, colors: state.colors });
    }
    if (state.interactive !== previous.interactive) {
      send({ type: 'setInteractive', enabled: state.interactive });
    }
    if (state.pickMode !== previous.pickMode) {
      send({ type: 'setPickMode', enabled: state.pickMode });
    }
    if (state.markers !== previous.markers) {
      send({ type: 'setMarkers', markers: state.markers });
    }
    if (state.selectedId !== previous.selectedId) {
      send({ type: 'setSelected', id: state.selectedId });
    }
    if (state.userLocation !== previous.userLocation) {
      send({ type: 'setUserLocation', location: state.userLocation });
    }
    const inset = normalizeInset(state.bottomInset);
    if (inset !== normalizeInset(previous.bottomInset)) {
      send({ type: 'setBottomInset', px: inset });
    }
  }

  /** Handles one message from the page (an object, or its JSON text). */
  handleMessage(raw: unknown): void {
    const event = parseMapEvent(raw);
    if (!event) return;
    switch (event.type) {
      case 'ready': {
        this.ready = true;
        const { state, send } = this;
        send({ type: 'setTheme', colorScheme: state.colorScheme, colors: state.colors });
        send({ type: 'setInteractive', enabled: state.interactive });
        send({ type: 'setPickMode', enabled: state.pickMode });
        send({ type: 'setMarkers', markers: state.markers });
        send({ type: 'setSelected', id: state.selectedId });
        send({ type: 'setUserLocation', location: state.userLocation });
        // A (re)started page covers nothing: only a real inset needs telling, and before the
        // queued moves so that they land in the part of the map that is not covered.
        const inset = normalizeInset(state.bottomInset);
        if (inset > 0) send({ type: 'setBottomInset', px: inset });
        if (this.viewToRestore) {
          send({
            type: 'setView',
            center: this.viewToRestore.center,
            zoom: this.viewToRestore.zoom,
          });
          this.viewToRestore = null;
        }
        for (const command of this.pending.splice(0)) send(command);
        this.callbacks.onReady?.();
        break;
      }
      case 'regionChange':
        this.lastRegion = event.region;
        this.callbacks.onRegionChange?.(event.region);
        break;
      case 'markerPress':
        this.callbacks.onMarkerPress?.(event.id);
        break;
      case 'mapPress':
        this.callbacks.onMapPress?.(event.position);
        break;
      case 'longPress':
        this.callbacks.onLongPress?.(event.position);
        break;
      case 'error':
        if (event.message === 'tiles') this.callbacks.onTileError?.();
        break;
    }
  }

  /** Sends now when the page is ready, otherwise as soon as it is. */
  dispatch(command: MapCommand): void {
    if (this.ready) this.send(command);
    else this.pending.push(command);
  }

  /** The page is being started again: wait for its next "ready", then restore the view. */
  markReloading(): void {
    this.ready = false;
    this.viewToRestore = this.lastRegion;
  }
}

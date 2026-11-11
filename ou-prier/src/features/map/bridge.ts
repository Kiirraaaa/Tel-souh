import { useCallback, useEffect, useRef, useState } from 'react';

import { isValidLatLng } from '@/lib/geo';

import { buildMapHtml } from './map-html';
import type { MapCommand, MapEvent, MapRegion, PlacesMapHandle, PlacesMapProps } from './types';

/**
 * The half of the map bridge that lives in the app, shared by the native (WebView) and web
 * (iframe) wrappers: it builds the page once, turns later prop changes into commands, and
 * turns messages from the page into callbacks.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

function parseRegion(value: unknown): MapRegion | null {
  if (!isRecord(value) || !isRecord(value.center) || !isRecord(value.bounds)) return null;
  const { center, bounds, zoom } = value;
  const numbers = [bounds.south, bounds.north, bounds.west, bounds.east, zoom];
  if (!isValidLatLng({ lat: center.lat, lng: center.lng })) return null;
  if (!numbers.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  return {
    center: { lat: center.lat as number, lng: center.lng as number },
    zoom: zoom as number,
    bounds: {
      south: bounds.south as number,
      north: bounds.north as number,
      west: bounds.west as number,
      east: bounds.east as number,
    },
  };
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
      if (!isRecord(position) || !isValidLatLng({ lat: position.lat, lng: position.lng }))
        return null;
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
  const json = JSON.stringify(command)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `window.__ouPrierMap&&window.__ouPrierMap.receive(${json});true;`;
}

type Callbacks = Pick<
  PlacesMapProps,
  'onReady' | 'onRegionChange' | 'onMarkerPress' | 'onMapPress' | 'onLongPress' | 'onTileError'
>;

export function useMapBridge(props: PlacesMapProps, send: (command: MapCommand) => void) {
  const {
    markers,
    selectedId = null,
    userLocation = null,
    pickMode = false,
    interactive = true,
    colorScheme,
    colors,
  } = props;

  // Built once: later changes travel as commands, so the map never reloads or loses its position.
  const [html] = useState(() =>
    buildMapHtml({
      initialCenter: props.initialCenter,
      initialZoom: props.initialZoom ?? 14,
      tiles: props.tiles,
      colorScheme,
      colors,
      interactive,
      pickMode,
      lang: props.lang,
    }),
  );

  const ready = useRef(false);
  const pending = useRef<MapCommand[]>([]);
  const sendRef = useRef(send);
  const callbacks = useRef<Callbacks>({});
  const state = useRef({
    markers,
    selectedId,
    userLocation,
    pickMode,
    interactive,
    colorScheme,
    colors,
  });

  useEffect(() => {
    sendRef.current = send;
    callbacks.current = {
      onReady: props.onReady,
      onRegionChange: props.onRegionChange,
      onMarkerPress: props.onMarkerPress,
      onMapPress: props.onMapPress,
      onLongPress: props.onLongPress,
      onTileError: props.onTileError,
    };
    state.current = {
      markers,
      selectedId,
      userLocation,
      pickMode,
      interactive,
      colorScheme,
      colors,
    };
  });

  // Each effect forwards one prop. Before "ready" nothing is sent: the whole state goes at once then.
  useEffect(() => {
    if (ready.current) sendRef.current({ type: 'setTheme', colorScheme, colors });
  }, [colorScheme, colors]);
  useEffect(() => {
    if (ready.current) sendRef.current({ type: 'setMarkers', markers });
  }, [markers]);
  useEffect(() => {
    if (ready.current) sendRef.current({ type: 'setSelected', id: selectedId });
  }, [selectedId]);
  useEffect(() => {
    if (ready.current) sendRef.current({ type: 'setUserLocation', location: userLocation });
  }, [userLocation]);
  useEffect(() => {
    if (ready.current) sendRef.current({ type: 'setPickMode', enabled: pickMode });
  }, [pickMode]);
  useEffect(() => {
    if (ready.current) sendRef.current({ type: 'setInteractive', enabled: interactive });
  }, [interactive]);

  const handleMessage = useCallback((raw: unknown) => {
    const event = parseMapEvent(raw);
    if (!event) return;
    switch (event.type) {
      case 'ready': {
        ready.current = true;
        const current = state.current;
        const out = sendRef.current;
        out({ type: 'setTheme', colorScheme: current.colorScheme, colors: current.colors });
        out({ type: 'setInteractive', enabled: current.interactive });
        out({ type: 'setPickMode', enabled: current.pickMode });
        out({ type: 'setMarkers', markers: current.markers });
        out({ type: 'setSelected', id: current.selectedId });
        out({ type: 'setUserLocation', location: current.userLocation });
        for (const command of pending.current.splice(0)) out(command);
        callbacks.current.onReady?.();
        break;
      }
      case 'regionChange':
        callbacks.current.onRegionChange?.(event.region);
        break;
      case 'markerPress':
        callbacks.current.onMarkerPress?.(event.id);
        break;
      case 'mapPress':
        callbacks.current.onMapPress?.(event.position);
        break;
      case 'longPress':
        callbacks.current.onLongPress?.(event.position);
        break;
      case 'error':
        if (event.message === 'tiles') callbacks.current.onTileError?.();
        break;
    }
  }, []);

  /** Sends now when the page is ready, otherwise as soon as it is. */
  const dispatch = useCallback((command: MapCommand) => {
    if (ready.current) sendRef.current(command);
    else pending.current.push(command);
  }, []);

  /** Call when the page is being reloaded: commands wait for the next "ready". */
  const markReloading = useCallback(() => {
    ready.current = false;
  }, []);

  const handle = useCallback(
    (): PlacesMapHandle => ({
      flyTo: (center, zoom) => dispatch({ type: 'flyTo', center, zoom }),
      fitBounds: (bounds, paddingPx) => dispatch({ type: 'fitBounds', bounds, paddingPx }),
    }),
    [dispatch],
  );

  return { html, handleMessage, markReloading, handle };
}
